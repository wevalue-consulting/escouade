import type { Message } from "@ag-ui/core";
import type { Attachment } from "@copilotkit/react-core/v2";
import type { ReactionDuCollegue } from "@openbot/shared/reactions";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useBotLook } from "@/components/agents/bot-look";
import {
  ChatTranscript,
  skillLabels,
} from "@/components/channels/chat-transcript";
import {
  type AgentOption,
  type CommandOption,
  Composer,
  type ComposerDraft,
  type ComposerProps,
  type DroppedAttachments,
  type QueueAction,
  type QueuedMessage,
  reduceQueue,
} from "@/components/channels/composer";
import {
  attemptOf,
  createHandOver,
  fitsServerQueue,
  type HandOver,
  takeWithdrawalNews,
  watchWithdrawals,
  withdraw,
  withdrawalsIn,
  withdrawalsVersion,
} from "@/components/channels/composer/hand-over";
import {
  attachConversation,
  giveBackFailedSend,
  holdPage,
  leaveOffline,
  type OutboxSend,
  outboxSession,
  type ToServer,
  waitingIn,
} from "@/components/channels/composer/offline-outbox";
import {
  claimedDraft,
  type ServerQueue,
} from "@/components/channels/composer/server-queue";
import { OfflineNotice } from "@/components/channels/offline-notice";
import type { TranscriptSpeaker } from "@/components/channels/speaker";
import type { SujetsPrecedents } from "@/components/channels/sujet-separation";
import { NotifyPromptWhenUseful } from "@/components/notifications/notify-prompt";
import { attachmentUrl } from "@/lib/channels/attachments";
import { withdrawMessage } from "@/lib/channels/mutations";
import { BotOnScreen } from "@/lib/copilot/active-bot";
import { t } from "@/lib/i18n";
import { isOnline, useOnline } from "@/lib/online";
import { newId } from "../../lib/new-id";

// #1044 : une seule lecture en cours. Arrêter coupe toute la réponse,
// on ne le suggère pas pendant des actions parallèles.
function aideAgenda(dernier: Message | undefined) {
  if (dernier?.role !== "assistant" || dernier.toolCalls?.length !== 1)
    return null;
  const appel = dernier.toolCalls[0];
  return typeof appel?.id === "string" &&
    appel.function?.name === "mcp__microsoft-365__list_events" ? (
    <AttenteAgenda key={appel.id} />
  ) : null;
}

function AttenteAgenda() {
  const [lent, afficher] = useState(false);
  useEffect(() => {
    const delai = window.setTimeout(() => afficher(true), 10_000);
    return () => window.clearTimeout(delai);
  }, []);
  return (
    <div role="status">
      {lent && (
        <p className="pb-2 text-sm text-muted-foreground">
          {t(
            "La lecture de votre agenda prend du temps. Vous pouvez patienter ou choisir « Arrêter le collègue IA » pour interrompre la réponse, puis demander une trame sans agenda.",
            "Reading your calendar is taking a while. You can wait or choose “Stop the Bot” to interrupt the response, then ask for an outline without using your calendar.",
          )}
        </p>
      )}
    </div>
  );
}

export function ConversationView({
  messages,
  threadId,
  busy = false,
  notice,
  attached,
  questionId,
  agents = [],
  commands,
  channelId,
  firstFile,
  disabled = false,
  onSendHeld,
  onDraftChange,
  restoreQuestionnaire,
  clearRetriedDraft,
  watchAnswer,
  preparingMessage,
  preparingAnswer,
  pending = false,
  autoFocus = false,
  stopped,
  onRetry,
  working,
  stoppable,
  queueWhileBusy = false,
  restoring = false,
  intro,
  starterSuggestions,
  onSubmit,
  onStop,
  voiceCall,
  modelPicker,
  routine,
  initialValue,
  botOnScreen,
  serverQueue,
  speaker,
  earlier,
  reactions,
}: {
  messages: readonly Message[];
  threadId?: string;
  busy?: boolean;
  /** Shown above the composer. An error, or why this conversation is read-only. */
  notice?: ReactNode;
  /**
   * A drawer on the composer's top edge, for what the next message answers: a little narrower than
   * the composer, and tucked under it, so the two read as one control.
   */
  attached?: ReactNode;
  questionId?: string | undefined;
  agents?: readonly AgentOption[];
  /**
   * The `/` menu for this Bot's granted skills, supplied by the route that owns grant loading.
   */
  commands?: readonly CommandOption[];
  firstFile?: ComposerProps["firstFile"];
  channelId?: string;
  disabled?: boolean;
  /** Writing is open and sending waits on the caller; forwarded to the composer. */
  onSendHeld?: () => void;
  onDraftChange?: ComposerProps["onDraftChange"];
  restoreQuestionnaire?: ComposerProps["restoreQuestionnaire"];
  /** #1626 : vider le champ que « Réessayer » relance. Voir `Composer`. */
  clearRetriedDraft?: ComposerProps["clearRetriedDraft"];
  /** Dès le clic, avant même que le serveur ne rende la prise. */
  watchAnswer?: () => { check: () => void; unsubscribe: () => void };
  preparingMessage?: boolean;
  preparingAnswer?: boolean;
  /**
   * A turn is in flight: the Bot has been asked something and has not come back yet.
   *
   * It has to mean the TURN and not the run underneath it. A turn that uses the browser is several
   * runs in a row with the agent reporting itself idle between them, and a caller that passes its
   * agent's run status straight through will tell this component the conversation is free in the
   * middle of an answer. `queueWhileBusy` is the part that cannot survive that, because the queue
   * drains on this falling.
   */
  pending?: boolean;
  /** Focus the composer the moment it can take a caret; forwarded to the composer. */
  autoFocus?: boolean;
  /** Why the last turn ended without an answer. Drawn at the end of the transcript, not here. */
  stopped?: string;
  /**
   * Escouade (#527, #529) : relance la dernière demande, par un bouton « Réessayer » sous `stopped`,
   * ou sous la dernière réponse quand le tour n'a pas échoué. Absent quand elle ne peut pas repartir.
   * Le focus va ensuite à la zone de saisie.
   */
  onRetry?: () => void;
  /** Work the conversation waits on that is not this tab's run. Drawn at the end of the transcript. */
  working?: ReactNode;
  /**
   * There is a run for Stop to abort, which is a narrower fact than `pending` and is the honest one
   * to draw a Stop button from. Defaults to `pending` for a caller with no gap between the two.
   */
  stoppable?: boolean;
  /**
   * Let somebody type at a Bot that is already working, and run what they typed when it finishes.
   *
   * Off by default, and asked for rather than assumed, because it is only true of a conversation
   * that will still be here when the turn ends. The compose screen creates the channel on send and
   * navigates away; a message parked there would go down with the unmount, and a message that
   * silently disappears is a worse answer than a send button that will not go.
   *
   * The other place somebody talks to a Bot, the direct `/bot` chat, does not get this either, and
   * not by a decision made here: that screen draws CopilotKit's own chat rather than this composer,
   * so there is nothing on it for this flag to reach. Giving it the same affordance means either
   * moving it onto this composer or asking for it upstream, and neither is a queue.
   */
  queueWhileBusy?: boolean;
  /** History has been asked for and has not arrived. Drawn as placeholder rows; see `ChatTranscript`. */
  restoring?: boolean;
  /**
   * The top of the conversation, drawn above the first message and scrolled away with it. Only
   * where Bots are orbs (`useBotLook`); elsewhere the transcript starts at its first message.
   */
  intro?: ReactNode;
  /**
   * One-time starter tasks, separate from the Bot introduction and its attribution. Directly above
   * the composer, and not drawn while `attached` is out.
   */
  starterSuggestions?: ReactNode;
  onSubmit: (draft: ComposerDraft) => void | Promise<void>;
  /** Stop the Bot mid-answer; forwarded to turn the send button into a stop button. */
  onStop?: () => void;
  voiceCall?: { active: boolean; supported: boolean; onStart(): void };
  /** The composer's model picker. See `Composer`. */
  modelPicker?: ReactNode;
  /** The Bot and conversation for the composer's routine clock. See `Composer`. */
  routine?: { agentId: string; channelId: string };
  /**
   * Escouade (#127) : les mots que la zone de saisie contient en s'ouvrant, jamais envoyés sans la
   * personne. Lus une fois, comme le `Composer` les lit.
   */
  initialValue?: string;
  /**
   * Escouade (#150) : le collègue IA de cette conversation, que ses cartes lisent dès leur premier
   * rendu (`BotOnScreen`), et non après l'effet qui le déclare à toute l'app (`useActiveBot`).
   */
  botOnScreen?: string;
  /**
   * Escouade (#427) : la file gardée sur le serveur. Présente, un message écrit pendant un tour, en
   * ligne, y part au lieu d'attendre dans cet onglet ; ce qui y attend est dessiné d'après le
   * serveur, et cet onglet le prend à la fin de chaque tour. Voir `composer/server-queue.ts`.
   */
  serverQueue?: ServerQueue;
  /**
   * Escouade (#540) : le collègue IA de cette conversation en tête-à-tête, dont la tête et le nom
   * sont devant chacune de ses réponses. Voir `ChatTranscript`.
   */
  speaker?: TranscriptSpeaker;
  /** Escouade (#509) : les sujets précédents au-dessus de ce sujet. Voir `ChatTranscript`. */
  earlier?: SujetsPrecedents | undefined;
  /**
   * Escouade (#429) : les réactions du collègue IA sur les messages de la personne, par identifiant
   * de message (`useMessageReactions`). Voir `ChatTranscript`.
   */
  reactions?: ReadonlyMap<string, ReactionDuCollegue>;
}) {
  /*
   * THE QUEUE LIVES HERE BECAUSE BOTH HALVES OF IT DO.
   *
   * The composer is what knows a turn is in flight and is where a message is typed; the transcript
   * is where the person has to be able to see that it landed. This is the nearest thing that owns
   * them both, and putting the list in either one would mean handing it straight back out again.
   *
   * See `composer/queue.ts` for what this state is worth: it is memory in one tab, it does not
   * survive a reload, and it is not an outbox.
   *
   * Escouade (#555) : SAUF CE QUI ATTEND LE RÉSEAU. La vue qui se démonte hors ligne confie sa file à
   * `composer/offline-outbox.ts`, qui l'envoie au retour du réseau ; la vue qui se rouvre sur sa
   * conversation la reprend d'abord, ici. Lu sans être retiré, car React peut appeler cette
   * initialisation deux fois ; `attachConversation`, plus bas, le retire.
   */
  const orbs = useBotLook() === "orb";
  const [fromOutbox] = useState(() =>
    channelId === undefined ? undefined : waitingIn(channelId),
  );
  // Escouade (#555) : la session de la file de l'onglet à l'ouverture de cette vue ; voir `session`.
  const [outboxFrom] = useState(outboxSession);
  const [queued, setQueued] = useState<readonly QueuedMessage[]>(
    fromOutbox?.messages ?? [],
  );
  const queuedRef = useRef<readonly QueuedMessage[]>(queued);
  /**
   * Escouade (#555) : la file tient un message écrit hors ligne, qui n'est pas encore parti. Lu au
   * démontage, en plus de l'état du réseau à cet instant : le réseau peut revenir au moment même où
   * la personne change de conversation, avant que la file n'ait pu partir, et le message serait
   * alors lâché. Il le reste après un envoi raté depuis `offline-outbox.ts` : quitter de nouveau la
   * conversation ne le perd pas. Faux dès que la file est vide.
   */
  const waitsForNetwork = useRef(fromOutbox !== undefined);
  /**
   * Escouade (#555) : la vue est démontée. Un envoi parti d'elle qui échoue ensuite ne peut plus lui
   * rendre ses messages : ce qui a été écrit hors ligne va alors à `offline-outbox.ts`.
   */
  const gone = useRef(false);

  /**
   * Files the queue left behind AND the reason it did, forwarded to the composer so it can say so
   * rather than leaving somebody to notice on their own that a file they attached is not going to
   * be sent. See `reduceQueue`'s `droppedAttachments` for the two ways a row gets here.
   *
   * Saying so is only half of it, and `releaseStagedAttachment` below is the other half: these rows
   * are still staged server-side, and telling somebody about them without giving them back is a
   * warning shipped alongside its own cause.
   *
   * The cause travels with them because `reduceQueue` cannot supply it — it reports the same
   * `Attachment[]` whether the files were bumped off a merged draft by the cap or carried out of the
   * queue by a message somebody removed, and the composer's sentence for one is false about the
   * other.
   *
   * Only ever set, never appended to: each transition is its own event, and the composer is what
   * turns a new object here into new rejection lines, one batch per event, rather than this file
   * accumulating a list nobody here has any other use for.
   */
  const [droppedAttachments, setDroppedAttachments] =
    useState<DroppedAttachments>();

  /**
   * A turn this screen started and has not seen finish.
   *
   * It is a backstop under `pending` rather than the thing that makes `pending` usable. A caller
   * that reports the turn honestly already covers the gap between `onSubmit` being called and the
   * turn showing up in its own state; one that does not leaves a gap in which a person typing
   * quickly would have their second message read as the start of a second turn, two runs at once on
   * one thread racing each other's history.
   *
   * It cannot be the whole answer, and it was a mistake to let it look like one. This only knows
   * about turns that came in through the composer. A channel starts turns by other routes — the
   * first message of a new channel, a button inside a rendered component — and for those the only
   * thing standing between a parked correction and a mid-answer drain is what the caller passes as
   * `pending`.
   *
   * The composer tracks the same await for its own send button. Two trackers of one promise, which
   * is duplication, and they cannot drift: they rise in the same tick and fall on the same resolve.
   * The alternative is a callback out of the composer announcing an edge, which is a larger surface
   * for the same fact.
   */
  const [running, setRunning] = useState(false);
  const inFlight = pending || running;
  // #1103 : les lignes prises ne sont plus retirables. Le tour garde sa place
  // de la demande de prise jusqu'à la relecture qui suit sa fin ou sa restitution.
  const [taking, setTaking] = useState(false);
  const claiming = taking || serverQueue?.reconciling === true;

  /*
   * Escouade (#527) : HORS LIGNE, UN MESSAGE ATTEND DANS LA FILE AU LIEU DE PARTIR. Envoyé, il
   * s'affichait comme parti et ne l'était pas : le run ne peut pas joindre le serveur. Gardé dans la
   * file, il reste visible, marqué « Pas encore envoyé », se retire comme tout message en attente, et
   * part au retour du réseau : vers la file du serveur (`handsOver`, #2116), ou par le vidage plus bas
   * quand cette file ne le porte pas. Seulement là où la file existe (`queueWhileBusy`) : l'écran
   * d'une nouvelle conversation la quitte au premier envoi, et la création de la conversation y attend déjà le réseau d'elle-même.
   */
  const online = useOnline();
  /** This conversation's own markup, to find its composer for the caret after « Réessayer ». */
  const root = useRef<HTMLDivElement>(null);
  // #1322. Seul le bilan réellement affiché dans cette conversation expose
  // sa cible. Si le sujet change ou ses validations disparaissent, la ref
  // est détachée et le raccourci disparaît avec lui.
  const [bilan, setBilan] = useState<HTMLDetailsElement | null>(null);

  /**
   * Every change to the queue goes through here, so the ref and the state can never disagree.
   *
   * The ref is what the decisions read. React state is a render behind, and both callers below have
   * to know what is actually queued at the moment they are called rather than at the moment they
   * were last rendered — one of them is an effect firing on the same commit that emptied the list.
   *
   * THE WHOLE TRANSITION COMES BACK, NOT JUST THE RUN. It used to hand back `next.run` alone, which
   * was every caller's whole interest until a failed run became something either of them had to
   * answer for: a run can only be put back if you know which of the messages in it the queue
   * contributed, and that is on the transition beside it. Recomputing it out here would mean
   * re-deriving from a queue this function has already emptied.
   */
  const apply = useCallback((action: QueueAction) => {
    const next = reduceQueue(queuedRef.current, action);
    queuedRef.current = next.queue;
    setQueued(next.queue);
    if (next.queue.length === 0) {
      waitsForNetwork.current = false;
      heldBack.current = false;
    }
    // Only on an actual drop, so a settle or a remove that let go of nothing does not hand the
    // composer a fresh empty array it has no reason to react to.
    if (next.droppedAttachments.length > 0) {
      /*
       * THE ACTION IS WHAT SAYS WHICH OF THE TWO CAUSES THIS WAS, and this is the only place that
       * has both halves. `reduceQueue` reports the same `Attachment[]` whether the files were
       * bumped off a merged draft by the cap or carried out of the queue by a message somebody
       * removed, so the cause cannot be recovered downstream — and the composer's sentence for one
       * of them is false about the other.
       */
      for (const attachment of next.droppedAttachments) {
        releaseStagedAttachment(attachment);
      }
      setDroppedAttachments({
        attachments: next.droppedAttachments,
        cause:
          action.type === "remove"
            ? "queued-message-removed"
            : "merged-over-cap",
      });
    }
    return next;
  }, []);

  /**
   * WALKING AWAY WITH SOMETHING STILL PARKED IS THE THIRD WAY A ROW LOSES ITS LAST REFERENCE, and
   * until this it was the one way that said nothing and gave nothing back.
   *
   * IT USED TO BE THE FOURTH, and the one that went was a way a row should never have lost its last
   * reference at all: a drained turn whose send failed used to release everything it was carrying.
   * That one is now a restore — the messages go back in the queue, still holding their rows — so
   * the ways out are the two in `apply` above, a removal and the cap's excess, and this.
   *
   * The other two go through `apply` above. This one goes through React:
   * `queue.ts` is candid that the queue "lives and dies with the component holding it" and that
   * switching channels "takes anything parked in it with it" — but that paragraph is about the
   * person's WORDS, which they watched land on screen and can retype. It was never a statement
   * about the staged rows underneath them, and `releaseStagedAttachment` is explicit that a parked
   * entry holds the only reference anything has to those.
   *
   * WHAT IT COSTS TO SKIP, stated because it is smaller than the other two and the fix should be
   * priced honestly: the upload cap is scoped by `uploadGroup`, minted per composer mount, so this
   * orphan does not refuse anybody's next pick the way a removal's would — the composer that staged
   * it is gone and its group with it. It is storage held for up to a day by
   * `cull-staged-attachments.ts`, not a 409. Worth releasing anyway, because the row is bytes in a
   * table nobody will ever ask for again and the release is two lines.
   *
   * BEST-EFFORT IN THE STRICTEST SENSE. This runs during teardown, so the requests go out into a
   * component that is already gone and nothing here could act on an answer even in principle —
   * which is exactly what `releaseStagedAttachment` already is. A tab CLOSING is not this path at
   * all and is not chased: the page is going, `fetch` on the way out is not reliable, and the
   * sweeper is the honest answer for that one.
   *
   * The ref rather than the state, for the reason `apply` records: on an unmount that follows a
   * transition in the same commit, the state is a render behind and the ref is not. Empty on
   * StrictMode's development double-mount, which makes that pass a no-op.
   *
   * Escouade (#555) : SAUF HORS LIGNE, OÙ LA FILE EST CONFIÉE, PAS LÂCHÉE. Ce qui attend le réseau
   * part au retour du réseau dans cette conversation, la personne l'ayant quittée ou non : la file,
   * ses fichiers compris, va à `composer/offline-outbox.ts`, avec la façon de l'envoyer, qui est le
   * chemin de cette vue (`start`, donc `onSubmit`), réuni en un seul message comme le fait la file.
   * Ce que la file tient d'écrit hors ligne y va aussi après un envoi raté, retenu (`heldBack`) : il
   * revient à la personne quand elle rouvre la conversation. Un envoi raté en ligne, lui, reste lâché
   * au démontage, comme avant. Sur StrictMode, la file d'une vue rouverte n'est pas vide au faux
   * démontage : elle repart là d'où elle venait, et l'effet suivant la reprend.
   */
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      const left = queuedRef.current;
      if (
        left.length > 0 &&
        channelId !== undefined &&
        (waitsForNetwork.current || !isOnline())
      ) {
        leaveOffline(
          channelId,
          left,
          sendThrough(startRef),
          heldBack.current,
          outboxFrom,
          toServerRef.current(),
        );
        return;
      }
      for (const message of left) {
        for (const attachment of message.attachments) {
          releaseStagedAttachment(attachment);
        }
      }
    };
    // Keyed on the conversation for life: `ChannelChat` remounts this view for another one.
  }, [channelId, outboxFrom]);

  /**
   * A RUN BUILT OUT OF THIS QUEUE FAILED, SO THE DRAIN WAITS FOR A TURN BEFORE TRYING AGAIN.
   *
   * Without it the restore below is a spin. The drain effect reads `queuedRef` rather than the
   * state, so the restored messages are visible to it the instant `apply` writes them — and the
   * commit that clears `running` schedules that effect with no ordering guarantee against the
   * rejection that restores. The two land in either order, so on a server that is refusing every
   * request the queue could be re-sent immediately, fail, restore, and be re-sent again, as fast as
   * the round trip allows. A retry the person did not ask for is not a retry, it is a loop.
   *
   * A REF AND NOT STATE, for the reason `queuedRef` is one: the effect that reads this runs on the
   * commit that clears `running`, and a state update made in the rejection is a render behind. It
   * also must not itself cause a render — nothing on screen changes when a queue is held back; the
   * entries are drawn as parked either way.
   */
  const heldBack = useRef(fromOutbox?.held ?? false);

  /**
   * PUT A FAILED RUN'S MESSAGES BACK WHERE THEY CAME FROM, and hold the drain until somebody asks.
   *
   * The one answer to a failed send, used by both paths that can produce a run. See the drain's
   * `catch` for why restoring rather than releasing, and `heldBack` for why the hold.
   */
  const restoreFailedRun = useCallback(
    (messages: readonly QueuedMessage[]) => {
      if (messages.length === 0) {
        return;
      }
      // Before the restore, not after: the effect reads both off refs, and the guard has to be
      // true by the moment the queue is non-empty again rather than one statement later.
      heldBack.current = true;
      apply({ messages, type: "restore" });
    },
    [apply],
  );

  /*
   * Escouade (#555) : cette vue détient maintenant ce qu'elle a repris de `offline-outbox.ts`, et
   * reçoit ce que rendrait un envoi parti de là pendant qu'elle était fermée, s'il échoue.
   */
  const restoreFromOutbox = useCallback(
    (messages: readonly QueuedMessage[], held: boolean) => {
      if (messages.length === 0) return;
      waitsForNetwork.current = true;
      // La suite d'un envoi réussi (#2116) n'est pas retenue : elle part à son tour.
      if (held) restoreFailedRun(messages);
      else apply({ messages, type: "restore" });
    },
    [apply, restoreFailedRun],
  );
  useEffect(
    () =>
      channelId === undefined
        ? undefined
        : attachConversation(channelId, restoreFromOutbox),
    [channelId, restoreFromOutbox],
  );

  // #1125 : vérifier aussi les messages confiés à l'onglet quand la
  // conversation a été quittée. Une ancienne réponse reste retirable.
  const otherQuestion = (message: QueuedMessage) =>
    message.followUpTo !== undefined
      ? questionId !== undefined && message.followUpTo !== questionId
      : message.questionId !== undefined &&
        message.questionId !== questionId &&
        !(message.questionClosed && questionId === undefined);
  const staleAnswer = queued.some(otherQuestion);
  // Ne pas joindre la réponse en cours à un ancien message ordinaire.
  const separateAnswer =
    queued.some(ordinaryMessage) &&
    (questionId !== undefined ||
      queued.some((message) => !ordinaryMessage(message)));
  const start = async (
    draft: ComposerDraft,
    carried?: readonly QueuedMessage[],
    explicit = false,
  ) => {
    if (outboxFrom !== outboxSession()) return;
    if (carried?.some(otherQuestion)) throw new Error("Question changed");
    if (carried?.length && carried.every(ordinaryMessage))
      draft.ordinaryLocalMessage = true;
    const followUpTo = carried?.find(
      (message) => message.followUpTo,
    )?.followUpTo;
    if (followUpTo) draft.followUpTo = followUpTo;
    // Les copies préparées pour une éventuelle restitution suivent la file
    // même si la vue disparaît avant le retour de /respond.
    const closed = carried?.some((message) => message.questionClosed);
    const watch = closed && explicit ? watchAnswer?.() : undefined;
    if (closed && !watch) throw new Error("Confirmation required");
    if (watch) draft.checkConfirmedAnswer = watch.check;
    if (carried?.some((message) => message.questionId)) {
      draft.onQuestionClosed = (id) => {
        for (const message of carried)
          if (message.questionId === id) message.questionClosed = true;
      };
    }
    setRunning(true);
    try {
      await onSubmit(draft);
    } finally {
      watch?.unsubscribe();
      setRunning(false);
    }
  };
  /** Read through a ref so an inline `onSubmit` from the route does not re-run the drain effect. */
  const startRef = useRef(start);
  startRef.current = start;

  // Le champ récupère lui-même son brouillon sur un refus. La file reprend
  // uniquement ses propres lignes, avec leurs pièces et leurs commandes.
  const sendLocal = useCallback(
    (
      draft: ComposerDraft,
      carried: readonly QueuedMessage[],
      writtenOffline: boolean,
      explicit: boolean,
    ) => {
      const started = startRef.current(draft, carried, explicit);
      if (carried.length) {
        void started.catch(() => {
          // Escouade (#555) : écrits hors ligne, ils le restent ; voir `waitsForNetwork` et `gone`.
          if (writtenOffline && gone.current && channelId !== undefined) {
            giveBackFailedSend(
              channelId,
              carried,
              sendThrough(startRef),
              outboxFrom,
            );
            return;
          }
          if (writtenOffline) waitsForNetwork.current = true;
          restoreFailedRun(carried);
        });
      }
      return started;
    },
    [channelId, outboxFrom, restoreFailedRun],
  );

  /*
   * Escouade (#2116) : CE QUI A ÉTÉ ÉCRIT HORS LIGNE VA À LA FILE DU SERVEUR DÈS LE RETOUR DU RÉSEAU,
   * que la conversation travaille ou non, un message à la fois et dans l'ordre (`hand-over.ts`). Il
   * reste à l'écran, « Pas encore envoyé », jusqu'à la réponse du serveur ; la fin du tour le prend
   * ensuite, comme tout message en attente. Tant qu'une remise est possible ou partie, rien d'autre ne
   * l'envoie : ni le vidage, ni le message écrit ensuite, qui se met derrière lui.
   *
   * CE QUE CETTE FILE NE PORTE PAS (un message trop long, une réponse à une question) reste dans
   * l'onglet et part par le vidage, à son rang : l'onglet prend d'abord ce qu'il a remis avant lui
   * (`waitsBehind`). Sauf quand la file du serveur attend une confirmation : il n'attend pas ce geste.
   */
  const serverQueueRef = useRef(serverQueue);
  serverQueueRef.current = serverQueue;
  const canHandOver = serverQueue?.handOver !== undefined;
  const handsOver = useCallback(() => {
    const [first] = queuedRef.current;
    return (
      first !== undefined &&
      !heldBack.current &&
      fitsServerQueue(first) &&
      (serverQueueRef.current?.handOver !== undefined ||
        attemptOf(first.id) !== undefined)
    );
  }, []);
  const waitsBehind = useCallback(() => {
    const server = serverQueueRef.current?.latest?.();
    return (
      queuedRef.current.length > 0 &&
      !heldBack.current &&
      !handsOver() &&
      !!server &&
      !server.confirmation &&
      server.messages.some(
        ({ id, state }) => state !== "read" && attemptOf(id) !== undefined,
      )
    );
  }, [handsOver]);
  const handingOver = queued.length > 0 && handsOver();
  // D'après ce que ce rendu a reçu, jamais d'après `latest` : React laisse tomber les effets d'un rendu
  // que ni une prop ni un état n'a changé, et le vidage ne repasserait pas quand le rang se libère.
  const behind =
    queued.length > 0 &&
    !heldBack.current &&
    !handingOver &&
    !serverQueue?.confirmation &&
    (serverQueue?.messages.some(({ id }) => attemptOf(id)) ?? false);
  /** Ce qui s'écrit maintenant se met derrière ce qui attend ici, pour garder l'ordre. */
  const parksHere = handingOver || behind;
  const parkOffline = queueWhileBusy && (!online || parksHere);

  /**
   * Send now, or park it. Which one is the composer's call: it holds the only accurate view of
   * whether a turn is in flight, and `reduceQueue` holds what follows from the answer.
   */
  const submit = useCallback(
    (
      draft: ComposerDraft,
      whileBusy: boolean,
      origin?: Pick<QueuedMessage, "questionId" | "followUpTo">,
    ) => {
      const writtenOffline = waitsForNetwork.current;
      const next = apply({
        busy: whileBusy,
        ...origin,
        draft,
        id: newId(),
        type: "submit",
      });
      if (!next.run) {
        if (!isOnline() || handsOver() || waitsBehind()) {
          waitsForNetwork.current = true;
          // La personne a écrit : ce qui attendait après un envoi raté peut repartir, devant.
          setServerHeldBack(false);
        }
        return undefined;
      }
      // #1113 : la reprise volontaire reste liée à la question fermée,
      // même si elle part directement ou rejoint une file déjà remplie.
      if (origin?.followUpTo) next.run.followUpTo = origin.followUpTo;
      return sendLocal(next.run, next.restoreIfRunFails, writtenOffline, true);
    },
    [apply, handsOver, sendLocal, waitsBehind],
  );

  // #1127 : le clic reprend exactement les lignes affichées, sans emprunter
  // le brouillon. Une restitution ou un retrait intervenu depuis annule le clic.
  const serverWorking = serverQueue?.working ?? false;
  const drainLocal = useCallback(
    (confirmed?: readonly QueuedMessage[]) => {
      if (
        inFlight ||
        claiming ||
        serverWorking ||
        disabled ||
        staleAnswer ||
        !online ||
        !isOnline() ||
        outboxFrom !== outboxSession() ||
        (confirmed
          ? confirmed !== queuedRef.current
          : heldBack.current || waitsBehind()) ||
        handsOver()
      )
        return;
      const writtenOffline = waitsForNetwork.current;
      const next = apply({ type: "settle" });
      if (!next.run) {
        return;
      }
      void sendLocal(
        next.run,
        next.restoreIfRunFails,
        writtenOffline,
        !!confirmed,
      );
    },
    [
      apply,
      claiming,
      disabled,
      handsOver,
      inFlight,
      online,
      outboxFrom,
      sendLocal,
      staleAnswer,
      serverWorking,
      waitsBehind,
    ],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: `queued` et `behind` changent le rang (#2116).
  useEffect(() => {
    if (inFlight) {
      // La jonction à la réouverture ne confirme jamais un envoi hors ligne refusé.
      if (
        !waitsForNetwork.current &&
        !queuedRef.current.some((message) => message.questionId)
      )
        heldBack.current = false;
      return;
    }
    if (queuedRef.current.length) drainLocal();
  }, [drainLocal, inFlight, queued, behind]);

  /*
   * Escouade (#427) : LA FILE DU SERVEUR PART À LA FIN DU TOUR, PRISE PAR CET ONGLET.
   *
   * Le même moment que la file de l'onglet ci-dessus : aucun tour ici, et le serveur n'en sait
   * aucun ailleurs (`working` : une tâche programmée, un relais, une reprise, l'onglet d'un autre
   * appareil). L'onglet prend ce qui attend, en un seul passage conditionnel côté serveur, si bien
   * que deux onglets ouverts ne l'envoient qu'une fois, et l'envoie comme un seul message, sous
   * l'identifiant de la prise. Parti, la prise s'efface ; échoué, elle revient en file à sa place.
   *
   * La prise attend « a fini » côté serveur : un onglet qui demande avant que le serveur ait reçu la
   * fin de son tour ne prend rien, et reprend quand l'évènement de fin lui fait relire la file.
   *
   * UN ENVOI RATÉ RETIENT LA FILE JUSQU'AU TOUR SUIVANT, comme `heldBack` plus haut : sans quoi
   * l'échec la rendrait, la relecture la redonnerait à prendre, et l'onglet tournerait contre un
   * serveur qui refuse. Le serveur ne la renvoie pas non plus de lui-même : rendue par l'onglet,
   * elle attend la personne (`release`), et une prise dont le message est déjà entré dans le fil
   * s'efface au lieu de revenir. C'est la personne qui relance, en écrivant : son message se met
   * derrière ceux qui attendent (`queueBehindServer`), et tous partent ensemble, dans l'ordre.
   *
   * Ce qui a été écrit hors ligne rejoint d'abord la file du serveur (#2116), pour partir avec elle. Ce
   * que cette file ne porte pas part de l'onglet, avant elle, sauf derrière ce que l'onglet y a remis.
   */
  const [serverHeldBack, setServerHeldBack] = useState(false);
  // Une prise vide ne se redemande pas en boucle. Une nouvelle ligne, même
  // avec le même texte et le même nombre de messages, change cette liste.
  const lastClaim = useRef("");
  const serverWaiting = serverQueue?.messages.map((m) => m.id).join(",") ?? "";
  const serverBusy = online && serverWorking;
  /** Le refus du serveur pour le dernier message mis en attente (dix déjà, trop long), dit sous la conversation. */
  const [queueRefusal, setQueueRefusal] = useState<string>();
  const queueOnServer = useCallback(
    async (draft: ComposerDraft) => {
      if (outboxFrom !== outboxSession()) return;
      const queue = serverQueueRef.current;
      if (!queue) throw new Error("No server queue.");
      try {
        await queue.add(draft);
        if (outboxFrom !== outboxSession()) return;
        setQueueRefusal(undefined);
        // La personne a écrit : ce qui attendait après un envoi raté peut repartir, avec son message.
        setServerHeldBack(false);
      } catch (error) {
        // Ne pas restituer le brouillon de l'ancienne session au champ.
        if (outboxFrom !== outboxSession()) return;
        setQueueRefusal(error instanceof Error ? error.message : undefined);
        throw error;
      }
    },
    [outboxFrom],
  );
  // Un refus dit pendant un tour ne vaut plus une fois le tour fini.
  useEffect(() => {
    if (!inFlight && !serverBusy) setQueueRefusal(undefined);
  }, [inFlight, serverBusy]);
  const confirmation = serverQueue?.confirmation;
  const takeQueue = useCallback(
    async (
      queue: ServerQueue,
      explicit?: string,
    ): Promise<"none" | "ran" | "failed"> => {
      // Une confirmation manuelle appartient elle aussi à la session qui a ouvert cette vue.
      if (outboxFrom !== outboxSession()) return "none";
      // Escouade (#2116) : un message que la personne retire y est peut-être encore.
      if (withdrawalsIn(channelId).ids.length > 0) return "none";
      const watch = explicit ? watchAnswer?.() : undefined;
      setTaking(true);
      let settled = false;
      try {
        const claimed = await queue.claim(explicit);
        if (!claimed || outboxFrom !== outboxSession()) return "none";
        try {
          const draft = claimedDraft(claimed);
          // Escouade (#2116) : écrit hors ligne, il reste un message ordinaire (#1125), même si une
          // question est arrivée pendant la coupure.
          if (claimed.messages.some(({ id }) => attemptOf(id)))
            draft.ordinaryLocalMessage = true;
          if (watch) draft.checkConfirmedAnswer = watch.check;
          await startRef.current(draft);
          settled = true;
        } catch {
          if (outboxFrom !== outboxSession()) return "none";
          // Un nouvel ajout pendant la restitution doit pouvoir relancer la file.
          setServerHeldBack(true);
        }
        // Une prise de la session fermée sera récupérée par le serveur.
        if (outboxFrom !== outboxSession()) return "none";
        await queue.finish(claimed, settled);
        return settled ? "ran" : "failed";
      } catch {
        if (outboxFrom === outboxSession()) setServerHeldBack(true);
        return settled ? "ran" : "failed";
      } finally {
        watch?.unsubscribe();
        if (outboxFrom === outboxSession()) setTaking(false);
      }
    },
    [channelId, outboxFrom, watchAnswer],
  );
  // Escouade (#2116) : les retraits que le serveur n'a pas confirmés survivent à cette vue.
  const withdrawalsChange = useSyncExternalStore(
    watchWithdrawals,
    withdrawalsVersion,
  );
  const withdrawing = withdrawalsIn(channelId);
  // biome-ignore lint/correctness/useExhaustiveDependencies: relu à chaque changement des retraits.
  useEffect(() => {
    const news = channelId && takeWithdrawalNews(channelId);
    if (news) setQueueRefusal(news);
  }, [channelId, withdrawalsChange]);
  /** Escouade (#2116) : ce que tenait la file du serveur quand elle s'est dite pleine. */
  const [fullAt, setFullAt] = useState<string>();
  const fullAtRef = useRef(fullAt);
  fullAtRef.current = fullAt;
  const serverWaitingRef = useRef(serverWaiting);
  serverWaitingRef.current = serverWaiting;
  const handOverRef = useRef<HandOver | null>(null);
  useEffect(() => {
    const handOver = createHandOver({
      next: () => {
        const [message] = queuedRef.current;
        const send = serverQueueRef.current?.handOver;
        if (
          !message ||
          !send ||
          !handsOver() ||
          !isOnline() ||
          outboxFrom !== outboxSession() ||
          fullAtRef.current === serverWaitingRef.current
        )
          return undefined;
        return { message, send: () => send(message) };
      },
      accepted: ({ id }) => {
        if (outboxFrom !== outboxSession()) return;
        apply({ id, type: "accepted" });
        setFullAt(undefined);
        // La personne a écrit : ce qui attendait après un envoi raté peut repartir avec ses mots.
        setServerHeldBack(false);
      },
      refused: (_message, error) => {
        if (outboxFrom !== outboxSession()) return;
        heldBack.current = true;
        setQueueRefusal(error instanceof Error ? error.message : undefined);
        // `heldBack` seul ne redessine rien, et l'écran propose maintenant de les envoyer.
        queuedRef.current = [...queuedRef.current];
        setQueued(queuedRef.current);
      },
      full: () => {
        fullAtRef.current = serverWaitingRef.current;
        setFullAt(serverWaitingRef.current);
        return false;
      },
    });
    handOverRef.current = handOver;
    const back = () => handOver.wake(true);
    window.addEventListener("online", back);
    return () => {
      window.removeEventListener("online", back);
      handOver.stop();
    };
  }, [apply, handsOver, outboxFrom]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: chacun peut permettre une remise.
  useEffect(() => {
    handOverRef.current?.wake();
  }, [queued, online, canHandOver, serverWaiting, fullAt]);
  // Vu dans la file du serveur, il est accepté, même si la réponse de sa remise s'est perdue.
  const onServer = [
    ...(serverQueue?.messages.map((message) => message.id) ?? []),
    ...(serverQueue?.read ?? []),
  ];
  const landed = queued.find(({ id }) => onServer.includes(id))?.id;
  useEffect(() => {
    if (landed) apply({ id: landed, type: "accepted" });
  }, [apply, landed]);
  // Recharger perdrait ce que le serveur n'a pas : la page le demande avant (`guardPage`).
  const holds = queued.length > 0;
  useEffect(
    () => (holds ? holdPage(outboxFrom) : undefined),
    [holds, outboxFrom],
  );
  /** Pour `offline-outbox.ts`, quand la personne a quitté la conversation. */
  const toServerRef = useRef((): ToServer | undefined => undefined);
  toServerRef.current = () => {
    const queue = serverQueueRef.current;
    if (!queue?.handOver || !queue.reread) return undefined;
    const { handOver, reread } = queue;
    return {
      handOver,
      take: () => takeQueue(queue),
      state: async () => {
        const now = await reread().catch(() => undefined);
        if (!now || now.working) return "busy";
        return !now.confirmation &&
          now.messages.some(
            ({ id, state }) => state !== "read" && attemptOf(id) !== undefined,
          )
          ? "behind"
          : "free";
      },
    };
  };

  /**
   * **Retirer** un message écrit dans cet onglet. Escouade (#2116) : si une remise est partie, le
   * serveur l'a peut-être, ou l'a déjà et le montre. Il quitte la file d'ici tout de suite, pour que rien ne le remette, et le retrait se
   * demande au serveur jusqu'à sa réponse, même si la personne change d'écran (`withdraw`).
   */
  const removeLocal = (id: string) => {
    const message = queuedRef.current.find((each) => each.id === id);
    if (!attemptOf(id) || channelId === undefined) {
      apply({ id, type: "remove" });
      return;
    }
    const ask = serverQueue?.withdraw;
    // Ses pièces jointes restent au serveur tant qu'il ne dit pas s'il l'a reçu.
    void withdraw({
      channelId,
      id,
      ask: () => (ask ? ask(id) : withdrawMessage(channelId, id)),
      neverArrived: () => message?.attachments.forEach(releaseStagedAttachment),
    });
    apply({ id, type: "accepted" });
  };

  // Le vidage local peut avoir déjà vidé la ref dans ce même commit.
  // Attendre le rendu suivant avant toute prise, y compris après un retrait.
  const localWaiting = queued.length > 0;
  useEffect(() => {
    if (claiming || confirmation || outboxFrom !== outboxSession()) return;
    if (inFlight || serverWorking || !online || disabled || !serverWaiting) {
      lastClaim.current = "";
      if (inFlight) setServerHeldBack(false);
      return;
    }
    const queue = serverQueueRef.current;
    if (!queue || serverHeldBack || lastClaim.current === serverWaiting) return;
    // Escouade (#2116) : la file du serveur est pleine, la prendre fait la place qui manque.
    // De même, ce qu'elle tient de cet onglet part avant ce qu'elle ne porte pas.
    if (
      (localWaiting || queuedRef.current.length > 0) &&
      fullAt === undefined &&
      !behind
    )
      return;
    lastClaim.current = serverWaiting;
    void takeQueue(queue);
  }, [
    behind,
    claiming,
    confirmation,
    localWaiting,
    fullAt,
    takeQueue,
    disabled,
    inFlight,
    online,
    outboxFrom,
    serverHeldBack,
    serverWaiting,
    serverWorking,
  ]);

  /** Ce que le transcript dessine en attente : l'ordre de départ depuis cet onglet. */
  const mine = queued.filter(({ id }) => !onServer.includes(id));
  // Un message que la personne vient de retirer ne reparaît pas le temps que le serveur réponde.
  const onScreen = serverQueue
    ? [
        ...mine,
        ...serverQueue.messages.filter(
          ({ id }) => !withdrawing.ids.includes(id),
        ),
      ]
    : mine;

  /*
   * Escouade (#527) : « Réessayer », puis le curseur dans la zone de saisie. Le bouton disparaît au
   * clic (le tour a commencé), et le focus serait perdu sur la page ; la zone de saisie est l'endroit
   * d'où la personne continue, et elle n'est jamais désactivée pendant un tour.
   *
   * Pas tant qu'un message attend dans la file : l'échec d'un vidage le remet en file et le laisse
   * aussi dans le fil, et la relance aurait vidé la file à sa fin, envoyant la même demande deux fois.
   * Pas hors ligne non plus : elle échouerait aussitôt, et le bandeau dit déjà quoi attendre.
   */
  const retry =
    onRetry && online && !claiming && onScreen.length === 0
      ? () => {
          onRetry();
          // The composer's editor: the last text box of its column, under any drawer above it.
          Array.from(
            root.current?.querySelectorAll<HTMLElement>(
              '[data-slot="composer-column"] [role="textbox"]',
            ) ?? [],
          )
            .at(-1)
            ?.focus();
        }
      : undefined;

  return (
    <div className="flex flex-col flex-1 min-h-0" ref={root}>
      <div className="flex flex-1 min-h-0">
        {/*
         * The commands and their names as one string, rather than the option objects.
         *
         * The transcript needs them only to tell a real skill chip from a message that happens to
         * begin with a slash, and to name it; its message rows are memoised on primitives — handing them an
         * array would give every message a new prop identity on each refetch and re-render the whole
         * conversation to change nothing.
         */}
        <BotOnScreen botId={botOnScreen}>
          <ChatTranscript
            bilanRef={setBilan}
            threadId={threadId}
            busy={busy}
            commandLabels={skillLabels(commands ?? [])}
            {...(orbs && intro ? { intro } : {})}
            messages={messages}
            onRemoveQueued={(id) => {
              if (outboxFrom !== outboxSession()) return;
              if (
                !attemptOf(id) &&
                serverQueue?.messages.some((message) => message.id === id)
              ) {
                // Parti entre-temps (409) : le refus est dit, comme celui d'une mise en attente.
                void serverQueue.remove(id).catch((error) => {
                  if (outboxFrom !== outboxSession()) return;
                  setQueueRefusal(
                    error instanceof Error ? error.message : undefined,
                  );
                });
                return;
              }
              removeLocal(id);
            }}
            queued={onScreen}
            localCount={serverWaiting ? mine.length : 0}
            unsentCount={canHandOver || !online ? mine.length : 0}
            restoring={restoring}
            {...(stopped ? { stopped } : {})}
            {...(retry ? { onRetry: retry } : {})}
            working={working}
            {...(speaker ? { speaker } : {})}
            {...(serverQueue?.read?.length ? { read: serverQueue.read } : {})}
            {...(reactions?.size ? { reactions } : {})}
            {...(earlier ? { earlier } : {})}
          />
        </BotOnScreen>
      </div>
      {/*
       * THE TRANSCRIPT'S SIDE INSET IN A NARROW PANE, AND THE SAME 768px COMPOSER IN A WIDE ONE.
       *
       * The composer had no inset of its own, so in a pane narrower than its 768px column it ran to
       * the pane's border, and the starter tasks above it with it, while the transcript kept 16px a
       * side. Now the column always pads `px-4`, as the transcript's does, and is allowed 2rem more
       * than `max-w-3xl` to pay for it: from an 800px pane up the composer is 768px wide exactly as
       * before, and below that it stands 16px off each edge.
       *
       * A width, not a breakpoint, on purpose. A viewport breakpoint does not know how much of the
       * window the sidebar takes, and a container query would need `@container` on an ancestor of
       * the composer, which is layout containment: it would become the containing block for the @
       * menu, which is `position: fixed` at the caret (see `DictationSurface`).
       */}
      <div
        className="mx-auto w-full max-w-[calc(var(--container-3xl)+2rem)] shrink-0 px-4 pb-4"
        data-slot="composer-column"
      >
        {notice}
        {staleAnswer ? (
          <p role="status" className="pb-2 text-sm">
            {t(
              "Une réponse en attente concerne une autre question. Retirez-la avant de poursuivre.",
              "A waiting answer belongs to another question. Remove it before continuing.",
            )}
          </p>
        ) : null}
        {separateAnswer && !staleAnswer ? (
          <p role="status" className="pb-2 text-sm">
            {t(
              "Le message en attente dans cet onglet partira séparément. Vous pourrez envoyer votre réponse ensuite.",
              "The message queued in this tab will go separately. You can send your answer afterwards.",
            )}
          </p>
        ) : null}
        {localWaiting &&
        heldBack.current &&
        online &&
        !inFlight &&
        !staleAnswer ? (
          <p className="pb-2 text-sm" role="status">
            {queued[0]?.questionClosed
              ? t(
                  "La question est fermée. Votre réponse partira comme un message ordinaire.",
                  "The question is closed. Your answer will be sent as a regular message.",
                )
              : t(
                  "Le brouillon restera dans la zone de saisie.",
                  "Your draft will stay in the message box.",
                )}{" "}
            <button
              type="button"
              className="underline disabled:opacity-50"
              disabled={disabled || claiming || serverWorking}
              onClick={() => drainLocal(queued)}
            >
              {t(
                "Envoyer les messages de cet onglet",
                "Send messages from this tab",
              )}
            </button>
          </p>
        ) : null}
        {serverQueue && confirmation && serverWaiting ? (
          <p className="pb-2 text-sm" role="status">
            {t(
              "Votre réponse reste en attente. Si vous l'envoyez ici, elle partira comme un message ordinaire.",
              "Your answer is still waiting. Sending it here will post it as a regular message.",
            )}{" "}
            <button
              type="button"
              className="underline disabled:opacity-50"
              disabled={
                disabled ||
                claiming ||
                inFlight ||
                serverWorking ||
                !online ||
                queued.length > 0
              }
              onClick={() => void takeQueue(serverQueue, confirmation)}
            >
              {t("Envoyer les messages en attente", "Send waiting messages")}
            </button>
          </p>
        ) : null}
        {queueRefusal ? (
          <p className="pb-2 text-sm text-destructive" role="alert">
            {queueRefusal}
          </p>
        ) : null}
        {/* Escouade (#2116) : la région est là avant son texte, comme celle du bandeau. */}
        <div role="status" data-slot="retrait-en-attente">
          {withdrawing.unanswered ? (
            <p className="pb-2 text-sm">
              {t(
                "Votre retrait attend la réponse du serveur. Si le message n'est pas encore parti au collègue IA, il sera retiré. Gardez cette page ouverte.",
                "Your removal is waiting for the server's answer. If the message hasn't gone to the Bot yet, it will be removed. Keep this page open.",
              )}
            </p>
          ) : null}
        </div>
        {/* Escouade (#527) : hors ligne, dit juste au-dessus de la zone de saisie. */}
        <OfflineNotice
          unsent={
            canHandOver &&
            queued.length > 0 &&
            !heldBack.current &&
            !(behind && serverHeldBack)
          }
        />
        {/*
         * Escouade (#530) : notifications are offered when one would serve, a turn that runs long or
         * a Bot that waits on the person here, rather than from the first message (see
         * `NotifyPromptWhenUseful`).
         */}
        <NotifyPromptWhenUseful
          busy={busy || inFlight}
          threadId={threadId}
          waiting={Boolean(attached)}
        />
        {/*
         * THE DRAWER IS THE LAST THING ABOVE THE COMPOSER, AND THE STARTER TASKS STEP ASIDE FOR IT.
         *
         * It is tucked under the composer (`-mb-4`, no bottom border), so anything drawn between the
         * two lands on its open bottom edge. The starter tasks and the notifications offer used to
         * sit there, and the question the Bot was waiting on read as cut off behind them.
         *
         * The starter tasks give way rather than move above the drawer: while the Bot waits on an
         * answer they cannot start anything (`channel-chat.tsx` disables them), they look the same
         * disabled, and in the Desktop's default window the room belongs to the question. They come
         * back when it is answered or dismissed.
         */}
        {attached ? (
          <div
            className="mx-5 -mb-4 rounded-t-2xl border border-border border-b-0 bg-muted pb-4"
            data-slot="composer-drawer"
          >
            {attached}
          </div>
        ) : (
          starterSuggestions
        )}
        <Composer
          afterInput={
            bilan && (
              <button
                type="button"
                className="absolute inset-x-1 bottom-full z-10 mb-5 rounded-md bg-card px-3 py-2 text-sm text-link underline underline-offset-4 shadow-sm not-focus:sr-only focus-visible:outline-2 focus-visible:outline-ring"
                onClick={() => {
                  const titre = bilan.querySelector("summary");
                  if (!titre?.isConnected) return;
                  // Suspendre le suivi au focus, avant l'ouverture. Aligner
                  // le titre après la mise en page du bilan, seulement si la
                  // personne ne s'est pas déjà déplacée ailleurs.
                  titre.focus({ preventScroll: true });
                  bilan.open = true;
                  window.requestAnimationFrame(() => {
                    if (bilan.open && document.activeElement === titre)
                      titre.scrollIntoView({
                        block: "start",
                        behavior: "instant",
                      });
                  });
                }}
              >
                {t("Aller au bilan des actions", "Go to action summary")}
              </button>
            )
          }
          questionId={questionId}
          sendBlocked={staleAnswer || separateAnswer || !!preparingAnswer}
          modelPicker={modelPicker}
          {...(routine ? { routine } : {})}
          {...(initialValue ? { initialValue } : {})}
          agents={agents}
          autoFocus={autoFocus}
          {...(channelId ? { channelId } : {})}
          firstFile={firstFile}
          {...(commands ? { commands } : {})}
          className="relative w-full mt-auto"
          compact
          voiceCall={voiceCall}
          disabled={disabled}
          {...(onSendHeld ? { onSendHeld } : {})}
          {...(onDraftChange ? { onDraftChange } : {})}
          restoreQuestionnaire={restoreQuestionnaire}
          clearRetriedDraft={clearRetriedDraft}
          preparingMessage={preparingMessage}
          preparingAnswer={preparingAnswer}
          droppedAttachments={droppedAttachments}
          onQueue={
            queueWhileBusy
              ? (draft) => {
                  submit(draft, true);
                }
              : undefined
          }
          {...(queueWhileBusy && serverQueue && online && !parksHere
            ? {
                onQueueToServer: queueOnServer,
                queueBehindServer: claiming || serverWaiting.length > 0,
              }
            : {})}
          onStop={onStop}
          stopHint={busy && !restoring && aideAgenda(messages.at(-1))}
          onAnswer={
            questionId
              ? async (draft) =>
                  submit(
                    draft,
                    parkOffline,
                    attached ? { questionId } : { followUpTo: questionId },
                  )
              : undefined
          }
          // Escouade (#527) : hors ligne, envoyer met en file ; voir `parkOffline`.
          onSubmit={(draft) => submit(draft, parkOffline)}
          /*
           * `inFlight` rather than the `pending` this was given. A drained turn is started from the
           * effect above rather than from the composer, so the composer's own send tracking knows
           * nothing about it — told only `pending`, it would believe the conversation was idle for
           * as long as the drained run took to start, and the next thing typed would open a third
           * turn instead of joining the queue.
           */
          pending={inFlight || serverBusy || claiming}
          /*
           * THE HALF OF THE PER-MESSAGE CAP THE COMPOSER CANNOT SEE.
           *
           * The composer counts what is on its own strip, and parking a message empties it. The
           * server counts every row this person has staged in that composer's `uploadGroup` that
           * has not been sent, and parking a message changes nothing about those: `attachedAt` is
           * written when the message really goes. So without this the two disagree by exactly the
           * size of the queue, and a ninth pick behind eight parked files is accepted here and
           * refused on arrival — a 409 the person was given no chance to avoid, phrased as a count
           * against a strip they can see is empty.
           *
           * READ OFF THE QUEUE ON EVERY RENDER RATHER THAN ACCUMULATED, which is what makes it fall
           * as well as rise. A running total would be right until somebody took a parked message
           * back, and then it would hold slots that nothing occupies — the same refusal, now issued
           * by their own client with no round trip to blame it on.
           *
           * `queued` and not `queuedRef`: this is a render, so the state is the value React is
           * drawing from, and the ref exists for the callbacks that cannot wait a render. They
           * agree here anyway — `apply` writes both on the same line.
           */
          queuedAttachmentCount={onScreen.reduce(
            (total, message) => total + message.attachments.length,
            0,
          )}
          /*
           * The caller's answer, not `inFlight`. `running` is true from the instant `start` is
           * entered, which is before `onSubmit` has done anything at all, so a Stop drawn from
           * `inFlight` appears while there is still nothing to stop — the press is swallowed and the
           * message goes anyway.
           */
          stoppable={stoppable ?? pending}
        />
      </div>
    </div>
  );
}

function ordinaryMessage(message: QueuedMessage) {
  return message.questionId === undefined && message.followUpTo === undefined;
}

/**
 * Escouade (#555) : l'envoi que fera `offline-outbox.ts` pour une vue, par le chemin de cette vue
 * (`start`, donc `onSubmit`), réuni en un seul message comme le fait la file. Rend ce qu'il faut
 * remettre en attente : rien quand l'envoi a réussi, ce qu'il portait quand il a échoué.
 */
function sendThrough(start: {
  readonly current: (
    draft: ComposerDraft,
    carried: readonly QueuedMessage[],
  ) => Promise<void>;
}): OutboxSend {
  return async (messages) => {
    const next = reduceQueue(messages, { type: "settle" });
    for (const attachment of next.droppedAttachments) {
      releaseStagedAttachment(attachment);
    }
    if (!next.run) return [];
    try {
      await start.current(next.run, next.restoreIfRunFails);
      return next.queue;
    } catch {
      return [...next.restoreIfRunFails, ...next.queue];
    }
  };
}

/**
 * GIVE BACK THE STAGED ROW BEHIND AN ATTACHMENT THE QUEUE HAS LET GO OF.
 *
 * The composer hands its staged attachments to the queue as a message is parked and clears its own
 * strip in the same breath, so a parked entry holds the only reference anything has to those rows.
 * When `reduceQueue` reports one in `droppedAttachments` — a message taken back before it ran, or
 * the excess the cap re-check bumped off a drained turn — this is the last chance to release it.
 *
 * WHAT NOT DOING THIS COSTS. The row stays with `attachedAt IS NULL` until `cull-staged-
 * attachments.ts` sweeps it a day later. Until then the upload handler counts it against this
 * person's per-channel limit and refuses their ninth pick by naming files that are on nobody's
 * screen, with no way back to them. For the cap case that is the exact 409 the on-screen notice
 * exists to pre-empt, so leaving the row behind shipped the warning together with its cause.
 *
 * ONLY A ROW THAT EXISTS. `metadata.attachmentId` is written by `attachmentsConfigFor` from the
 * upload response, so an attachment that never finished uploading carries none and there is
 * nothing to delete — the same test `composer.tsx` applies before its own DELETE.
 *
 * BEST-EFFORT, AND DELIBERATELY UNINSPECTED, for the reason `composer.tsx` records against the
 * same request: the person did not ask for this, so neither of the two answers it can fail with —
 * 404 for a non-uploader, 409 for an attachment already sent — is anything they could act on.
 *
 * THE SECOND CALLER OF THIS ENDPOINT, and deliberately not shared with the first. `composer.tsx`
 * owns the identical two lines for its own strip; a common helper is the right end state and is a
 * change to a file this one does not own, so the duplication is written down here rather than
 * reached across for.
 */
function releaseStagedAttachment(attachment: Attachment): void {
  const metadata = attachment.metadata as
    | { attachmentId?: unknown }
    | undefined;
  if (typeof metadata?.attachmentId !== "string") {
    return;
  }
  void fetch(attachmentUrl(metadata.attachmentId), {
    method: "DELETE",
    credentials: "include",
  }).catch(() => undefined);
}
