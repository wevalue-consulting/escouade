/**
 * The AG-UI agent OpenTag calls. See `opentag.ts` for the pairing contract.
 *
 * Order matters and is the whole security story: the shared secret first, then OpenTag's sender
 * context, then the person's authenticated delivery binding. Only a bound sender reaches a turn, and
 * only their own Bot in their own canonical thread. Everyone else is told how to link, and nothing
 * runs.
 */
import { randomUUID } from "node:crypto";
import { placesNotionPage } from "@openbot/shared/notion-approval";
import { productName } from "@openbot/shared/product-name";
import { approvalPhrase, ownApprovalTool } from "@openbot/shared/tool-name";
import type { DrawnComponent } from "@openbot/toolkit/run-turn";
import { z } from "zod";
import { avecEnvoiIdentique } from "../approvals/envoi-identique";
import { usesMailSender } from "../approvals/mail";
import { recognizedSend } from "../approvals/policy";
import {
  type ApprovalCandidate,
  type ApprovalDecision,
  type ApprovalPolicyOutcome,
  type ApprovalRecord,
  type ApprovalStore,
  approvalPreview,
  offersStandingRule,
} from "../approvals/types";
import { reasonWithoutStatement } from "../db/query-failure";
import { withUsedBeforeWarning } from "../proactive/private-share";
import {
  ingestSlackEvent,
  type SlackTriggerEvent,
} from "../responsibilities/slack";
import { journaliserLeRefus, TraceRefuseeError } from "../trace-obligatoire";
import {
  agUiStream,
  approvalFields,
  COMPONENT_CALL_PREFIX,
  chartForOpenTag,
  chartSourcesLine,
  componentCallEvents,
  confirmWriteInterrupt,
  isComponentFollowUp,
  latestUserMessage,
  OPENTAG_CHART_TOOL,
  type OpenTagRunInput,
  type OpenTagTransport,
  parseChannelUser,
  parseOpenTagRunInput,
  resumeFromInput,
  senderFromContext,
  shownWholeInChat,
  textEvents,
} from "./opentag";
import type { DeliveryRouter } from "./router";
import type { DeliveryStore } from "./store";
import {
  type ChatTransport,
  type DeliveryBinding,
  DeliveryRefusedError,
  type DeliveryScope,
} from "./types";

/** The approvals service, named by what a paired chat surface may do with it. */
export type PairedApprovals = {
  store: {
    get(
      ownerUserId: string,
      id: string,
    ): Promise<{
      status: string;
      action: {
        actorId: string;
        botId: string;
        toolRef: string;
        effect: string;
        /** Where it acts, and what it is aimed at: the card names the action by both. */
        scope: string;
        target?: unknown;
        notionDestination?: ApprovalCandidate["notionDestination"];
        threadId: string;
        args: unknown;
        /** Why the gate asked; a check-in task's approval offers no "Always allow". */
        policy?: ApprovalPolicyOutcome;
        /** Escouade (#511) : ce que l'action fait, pour reconnaître un même partage privé. */
        actionDigest?: string;
      };
    }>;
    /**
     * Escouade (#511, point 3) : les demandes de la personne, pour lire, à la carte comme à la
     * décision, si un même partage privé a peut-être déjà été envoyé ({@link decidedNow}).
     */
    list?(ownerUserId: string): Promise<ApprovalRecord[]>;
    /**
     * Escouade (#524, point 4) : les accords du même contenu au-delà des 100 dernières demandes
     * (`servedLike` de approvals/types.ts), pour la même lecture.
     */
    servedLike?: ApprovalStore["servedLike"];
    /** Escouade (#1845) : si une autre carte du même message attend encore (approvals/un-seul-tour.ts). */
    tour?: Pick<NonNullable<ApprovalStore["tour"]>, "autreCarteEnAttente">;
  };
  decide(
    ownerUserId: string,
    id: string,
    decision: ApprovalDecision,
  ): Promise<unknown>;
  answerQuestion(
    ownerUserId: string,
    id: string,
    response: string,
  ): Promise<unknown>;
  inbox(ownerUserId: string): Promise<{
    questions: { id: string; threadId: string; question: string }[];
  }>;
};

export type OpenTagAgentDeps = {
  opentag: OpenTagTransport;
  router: Pick<DeliveryRouter, "converse" | "notify">;
  store: Pick<
    DeliveryStore,
    | "findBinding"
    | "readChallenge"
    | "consumeChallenge"
    | "bind"
    | "botIdentity"
  >;
  scopeFor(
    owner: string,
    channelId: string,
    agentId: string,
  ): Promise<DeliveryScope | null>;
  approvals?: PairedApprovals;
  /** Slack trigger ingest; defaults to the responsibilities lane's `ingestSlackEvent`. */
  ingestSlack?: (event: SlackTriggerEvent) => Promise<unknown>;
  /**
   * OpenBot linked-account codes (Connections) from a Slack sender. Reachability
   * codes are checked first; this is used for any code that is not a live one (an expired or used
   * Reachability code falls through too, matches no account code, and gets the usual expired reply).
   * An account code is redeemed only in a direct message. One posted in a shared conversation is
   * cancelled (`discard`), since anyone there could send it first and bind their own Slack account
   * to its issuer: with a mention the issuer is told to make a new one; without one (an observed
   * post) it is cancelled quietly and redacted before the Slack triggers see the message.
   */
  identity?: {
    redeem(
      code: string,
      sender: { teamId: string; userId: string },
    ): Promise<"linked" | "conflict" | "invalid">;
    /** Cancels a live account code; true when one was cancelled. */
    discard(code: string): Promise<boolean>;
  };
};

const LINK =
  /\blink\s+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i;
const LINKS = new RegExp(LINK.source, "gi");

/**
 * A channel post the app was not mentioned in: everyone there has seen any link code in it,
 * Reachability or account, so on Slack each one is cancelled, quietly (an observe run never
 * replies; Teams waits on the same rule as `link`). The codes are redacted rather than
 * the message dropped, so the post still fires the owners' message triggers without carrying a
 * code. A failed cancel is logged and never stops the triggers.
 */
async function withoutLinkCodes(
  deps: OpenTagAgentDeps,
  sender: { transport: ChatTransport },
  text: string,
) {
  const codes = [...text.matchAll(LINKS)].map((m) => m[1]?.toLowerCase());
  if (!codes.length) return text;
  for (const code of codes) {
    if (!code) continue;
    // Each cancel is tried on its own: a store that fails to spend a Reachability code must not
    // leave an account code with the same value live, and the other way round.
    if (sender.transport !== "slack") continue;
    await logFailure(() => cancelReachabilityCode(deps, code));
    const identity = deps.identity;
    if (identity) await logFailure(() => identity.discard(code));
  }
  return text.replace(LINKS, "link [code removed]");
}

async function logFailure(cancel: () => Promise<unknown>) {
  try {
    await cancel();
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "opentag-link-code-discard-error",
        errorType: error instanceof Error ? error.name : "UnknownError",
      }),
    );
  }
}

/** Spends a live Reachability code without binding anyone; true when one was cancelled. */
async function cancelReachabilityCode(deps: OpenTagAgentDeps, code: string) {
  const challenge = await deps.store.readChallenge(code);
  return Boolean(
    challenge &&
      (await deps.store.consumeChallenge(code, challenge.ownerUserId)),
  );
}

const cancelledInShared = () =>
  `That code was posted where others could see it, so I cancelled it. Create a new one in ${productName()} and send it to me in a direct message.`;

const platformName = (transport: ChatTransport) =>
  transport === "teams" ? "Microsoft Teams" : "Slack";

export function linkInstructions(transport: ChatTransport) {
  const product = productName();
  return `I don't know who you are in ${product} yet, so I did not run anything. In ${product}, open the Bot's page, choose Reaching you and the conversation, pick ${platformName(transport)}, and send me the \`link <code>\` message it shows you.`;
}

export async function handleOpenTagRun(
  deps: OpenTagAgentDeps,
  request: Request,
): Promise<Response> {
  if (!deps.opentag.authenticates(request.headers.get("authorization")))
    return Response.json(
      { error: "Invalid OpenTag credentials." },
      { status: 401 },
    );
  let input: OpenTagRunInput;
  try {
    input = parseOpenTagRunInput(await request.json());
  } catch (error) {
    // Where the run failed to parse, never what it said: paths and codes only.
    console.error(
      JSON.stringify({
        type: "opentag-run-invalid",
        issues:
          error instanceof z.ZodError
            ? error.issues.slice(0, 10).map(({ path, code }) => ({
                path: path.join("."),
                code,
              }))
            : [
                {
                  path: "",
                  code: error instanceof Error ? error.name : "unknown",
                },
              ],
      }),
    );
    return Response.json(
      { error: "Supply a valid AG-UI run." },
      { status: 400 },
    );
  }
  const signal = request.signal;
  const stream = agUiStream(async (emit) => {
    const { threadId, runId } = input;
    emit({ type: "RUN_STARTED", threadId, runId });
    const say = (text: string) => {
      for (const event of textEvents(randomUUID(), text)) emit(event);
    };
    try {
      const outcome = await answer(deps, input, signal);
      say(outcome.text);
      // The Bot's charts, drawn natively by the Channel when it offers its chart component.
      if (input.tools.some((tool) => tool.name === OPENTAG_CHART_TOOL))
        for (const component of outcome.components ?? []) {
          const args = chartForOpenTag(component);
          if (!args) continue;
          for (const event of componentCallEvents(
            `${COMPONENT_CALL_PREFIX}${randomUUID()}`,
            OPENTAG_CHART_TOOL,
            args,
          ))
            emit(event);
          say(chartSourcesLine(component.args));
        }
      if (outcome.interrupt)
        emit({
          type: "CUSTOM",
          name: "on_interrupt",
          value: outcome.interrupt,
        });
      emit({ type: "RUN_FINISHED", threadId, runId });
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "opentag-run-error",
          errorType: error instanceof Error ? error.name : "UnknownError",
        }),
      );
      emit({
        type: "RUN_ERROR",
        message:
          error instanceof DeliveryRefusedError
            ? error.message
            : `${productName()} could not complete this turn. Try again, or open the conversation in ${productName()}.`,
      });
    }
  });
  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    },
  });
}

async function answer(
  deps: OpenTagAgentDeps,
  input: OpenTagRunInput,
  signal: AbortSignal,
): Promise<{
  text: string;
  interrupt?: unknown;
  components?: DrawnComponent[];
}> {
  // The Channel drew our chart and runs us again with its result; the turn already answered.
  if (isComponentFollowUp(input)) return { text: "" };
  const resume = resumeFromInput(input);
  if (resume) return decideFromCard(deps, resume);

  const sender = senderFromContext(input);
  if (!sender)
    return {
      text: `OpenTag did not say who sent this message, so ${productName()} did not run anything. Update OpenTag to a version that forwards the sender context.`,
    };
  // Something to watch, not to answer: feed the owner's Slack triggers and stay quiet.
  if (sender.observe) {
    const text =
      sender.observe === "message" ? latestUserMessage(input)?.text : undefined;
    await feedSlackTriggers(deps, sender, {
      type: sender.observe,
      text: text && (await withoutLinkCodes(deps, sender, text)),
    });
    return { text: "" };
  }
  const message = latestUserMessage(input);
  if (!message?.text)
    return { text: "Send me a message and I'll pass it to your Bot." };

  const code = LINK.exec(message.text)?.[1];
  if (code) return link(deps, sender, code.toLowerCase());

  // One event per Slack message: a mention is `app_mention` only, never also a `message`. Fed
  // whether or not the author linked OpenBot: owners' triggers are decided by their own access.
  await feedSlackTriggers(deps, sender, {
    type: sender.mentioned ? "app_mention" : "message",
    text: message.text,
  });
  const bound = await ownedBinding(deps, sender);
  if (!bound) return { text: linkInstructions(sender.transport) };
  const answered = await answerOpenQuestion(deps, bound, message.text);
  if (answered) {
    const bot = await deps.store.botIdentity(bound.agentId);
    return {
      text: `Thanks. I passed your answer to ${bot?.name ?? "your Bot"}; it is continuing and will reply here.`,
    };
  }

  const result = await deps.router.converse({
    transport: sender.transport,
    realm: sender.realm,
    identity: sender.identity,
    // The platform event id survives an agent retry; the AG-UI message id is the fallback.
    externalId: sender.event
      ? `event:${sender.event}`
      : `${input.threadId}:${message.id ?? input.runId}`,
    text: message.text,
    signal,
  });
  if (result.kind === "unbound")
    return { text: linkInstructions(sender.transport) };
  if (result.kind === "duplicate")
    return { text: "I already passed that message to your Bot." };
  if (result.kind === "failed") return { text: `${result.message}` };
  if (result.kind === "queued") {
    const bot = await deps.store.botIdentity(result.binding.agentId);
    return {
      text: waitingAck(
        bot?.name ?? "Votre collègue IA",
        !result.replyHere || !deps.opentag.config.url
          ? "elsewhere"
          : sender.private
            ? "here"
            : "direct",
      ),
    };
  }

  if (!sender.private) return answerPrivately(deps, result);

  const questions = result.extras.questions.map((q) => q.text);
  const approvalId = result.extras.approvals[0];
  const parts = [result.replyText, ...questions].filter(Boolean);
  if (questions.length) parts.push("Reply here to answer.");
  if (approvalId) {
    const card = await approvalCard(deps, result.binding, approvalId);
    const others = result.extras.approvals.length - 1;
    // Escouade (#104) : dans la langue du message qu'elle accompagne ; le reste de cette couche est
    // encore en anglais (#196).
    if (others > 0)
      parts.push(
        card && "text" in card
          ? `${others} autre(s) demande(s) de validation attendent sur la page du collègue IA, dans ${productName()}.`
          : `${others} more approval request(s) are waiting on the Bot's page in ${productName()}.`,
      );
    if (card && "interrupt" in card)
      return { text: parts.join("\n\n"), interrupt: card.interrupt };
    parts.push(
      card?.text ??
        `Your Bot is waiting for an approval. Open the Bot's page in ${productName()} to review it.`,
    );
  } else if (result.kind === "waiting" && !parts.length) {
    parts.push(
      `Your Bot is waiting for a person. Open ${productName()} to continue.`,
    );
  }
  return {
    text: parts.join("\n\n") || "Done.",
    ...(result.components ? { components: result.components } : {}),
  };
}

/**
 * Escouade (#430, spec 14 §6) : l'accusé d'un message arrivé pendant que le collègue IA travaille.
 * Le message attend la fin du tour, puis part dans un tour à lui ; la phrase dit où arrivera la
 * réponse :
 *
 * - `here` : dans cette conversation, par l'envoi après coup ;
 * - `direct` : en message direct, car d'autres personnes peuvent lire cette conversation
 *   ({@link answerPrivately}) ;
 * - `elsewhere` : nulle part ici. Le déploiement n'a pas d'envoi après coup (`OPENTAG_URL`), ou les
 *   préférences de la personne ne font pas revenir les réponses de ce collègue IA sur cette
 *   messagerie : elle la lit dans le produit.
 *
 * En français, la langue du déploiement par défaut (#196) ; le reste de cette couche est encore en
 * anglais.
 */
export function waitingAck(
  name: string,
  reply: "here" | "direct" | "elsewhere",
): string {
  const waits = `${name} travaille encore sur autre chose. Votre message attend qu'il ait fini`;
  if (reply === "here") return `${waits}, et sa réponse arrivera ici.`;
  if (reply === "direct")
    return `${waits}, et sa réponse vous arrivera en message direct.`;
  return `${waits}. Sa réponse ne pourra pas vous être envoyée ici : lisez-la dans ${productName()}.`;
}

/**
 * The conversation may include other people, and the turn's output comes from the owner's private
 * conversation. So none of it is posted in the thread: the reply, questions and approval requests go
 * to the owner through the delivery outbox (their DM with the app, their other linked channels, their
 * phone), where failures are visible, and the thread only says where the answer went.
 */
async function answerPrivately(
  deps: OpenTagAgentDeps,
  result: Extract<
    Awaited<ReturnType<DeliveryRouter["converse"]>>,
    { extras: unknown }
  >,
) {
  const scope = {
    ownerUserId: result.binding.ownerUserId,
    channelId: result.binding.channelId,
    agentId: result.binding.agentId,
    threadId: result.binding.threadId,
  };
  if (result.replyText)
    await deps.router.notify(scope, {
      id: `opentag-reply:${result.inboxId}`,
      text: result.replyText,
      kind: "reply",
    });
  for (const question of result.extras.questions)
    await deps.router.notify(scope, {
      id: question.id,
      text: question.text,
      kind: "question",
      requestId: question.id,
    });
  const bot = await deps.store.botIdentity(result.binding.agentId);
  for (const approvalId of result.extras.approvals)
    await deps.router.notify(scope, {
      id: approvalId,
      text: `${bot?.name ?? "Your Bot"} is waiting for your approval. Open the Bot's page in ${productName()} to review it.`,
      kind: "approval",
      requestId: approvalId,
    });
  return {
    text: "Other people may be able to read this conversation, so I sent my answer to you directly.",
  };
}

/**
 * A message from a bound person who has an open question from this Bot answers that question.
 * Checked before running a fresh turn so the reply resumes the question's own continuation.
 */
export async function answerOpenQuestion(
  deps: OpenTagAgentDeps,
  binding: DeliveryBinding,
  text: string,
) {
  if (!deps.approvals) return null;
  const { questions } = await deps.approvals.inbox(binding.ownerUserId);
  const open = questions.find((q) => q.threadId === binding.threadId);
  if (!open) return null;
  await deps.approvals.answerQuestion(binding.ownerUserId, open.id, text);
  return open;
}

async function link(
  deps: OpenTagAgentDeps,
  sender: {
    transport: ChatTransport;
    realm: string;
    identity: string;
    private: boolean;
  },
  code: string,
) {
  const challenge = await deps.store.readChallenge(code);
  // A Reachability code binds whoever sends it to its issuer's Bot: their messages run as the
  // issuer, and the Bot's questions and approval requests go to them. Anyone else in a shared
  // conversation has seen it and could send it first, so it is only redeemed in a direct message
  // and one posted here is spent, the same rule as for an account code below. Slack only for now:
  // a Teams chat is private only by its conversation kind, and until OpenTag is confirmed to send
  // `personal` for a one-to-one chat, this rule could spend every code sent from Teams.
  if (challenge && sender.transport === "slack" && !sender.private) {
    await deps.store.consumeChallenge(code, challenge.ownerUserId);
    return { text: cancelledInShared() };
  }
  if (!challenge && sender.transport === "slack" && deps.identity) {
    // Anyone else in a shared conversation has now seen the code and could send it first, binding
    // their own Slack account to its issuer, so an account code is only redeemed in a direct
    // message and one posted here is cancelled (an unmentioned channel post is cancelled in
    // `withoutLinkCodes`).
    if (!sender.private) {
      if (await deps.identity.discard(code))
        return { text: cancelledInShared() };
      return {
        text: `That link code expired, was already used, or is for another app. Create a new one in ${productName()}.`,
      };
    }
    let outcome: Awaited<ReturnType<typeof deps.identity.redeem>>;
    try {
      outcome = await deps.identity.redeem(code, {
        teamId: sender.realm,
        userId: sender.identity,
      });
    } catch (error) {
      // Escouade (#549) : le registre a refusé la trace du lien ; rien n'est relié, le code reste.
      if (error instanceof TraceRefuseeError) {
        journaliserLeRefus(error);
        return {
          text: `Nothing was linked, because the audit trail couldn't record it. Send the same code again in a moment.`,
        };
      }
      throw error;
    }
    if (outcome === "linked")
      return {
        text: `Linked your Slack account to ${productName()}. You can see it under Connections.`,
      };
    if (outcome === "conflict")
      return {
        text: `This Slack account is already linked to another ${productName()} user.`,
      };
  }
  if (!challenge || challenge.transport !== sender.transport)
    return {
      text: `That link code expired, was already used, or is for another app. Create a new one in ${productName()}.`,
    };
  const scope = await deps.scopeFor(
    challenge.ownerUserId,
    challenge.channelId,
    challenge.agentId,
  );
  // Comme avant : le code d'une conversation qui a changé n'est pas dépensé, il ne sert plus.
  if (!scope || scope.threadId !== challenge.threadId)
    return {
      text: `That conversation changed. Create a new link code in ${productName()}.`,
    };
  try {
    /*
     * Escouade (#909, septième lot) : le code se dépense dans la transaction du lien. Un refus du
     * registre le laisse valable : la personne renvoie le même. Avant, il était dépensé avant le
     * lien, et perdu.
     */
    await deps.store.bind(
      {
        ...scope,
        transport: sender.transport,
        realm: sender.realm,
        identity: sender.identity,
        // Slack delivers a message addressed to a user id into that user's DM with the app.
        address: sender.identity,
      },
      undefined,
      {
        id: code,
        ownerUserId: challenge.ownerUserId,
        refus: `That link code expired, was already used, or is for another app. Create a new one in ${productName()}.`,
      },
    );
  } catch (error) {
    if (error instanceof DeliveryRefusedError) {
      // Un lien refusé (une autre personne, la permission fermée) dépense le code, comme avant.
      await deps.store.consumeChallenge(code, challenge.ownerUserId);
      return { text: error.message };
    }
    // Escouade (#549) : le registre a refusé la trace du lien, qui n'a pas été fait.
    if (error instanceof TraceRefuseeError) {
      journaliserLeRefus(error);
      return {
        text: `Nothing was linked, because the audit trail couldn't record it. Your link code still works: send it again in a moment.`,
      };
    }
    throw error;
  }
  const bot = await deps.store.botIdentity(scope.agentId);
  return {
    text: `Linked. Messages you send me here now go to ${bot?.name ?? "your Bot"} in your ${productName()} conversation, and its questions and approval requests will reach you here.`,
  };
}

/**
 * Escouade (#104) : vrai quand cette action ne s'autorise pas depuis Slack ou Teams. C'est toute
 * action fermée (`policy.closed`) que la carte de la messagerie ne montre pas en entier : dix lignes
 * au plus, un libellé de 60 caractères et une valeur de 300 au plus ({@link shownWholeInChat}).
 *
 * Fermée veut dire : une action toujours soumise du catalogue (un document Docs, une invitation
 * Microsoft 365, une écriture Grist, un partage privé), mais aussi tout type d'action que
 * l'administrateur a réglé sur « Demander à chaque fois » (`closedKind`, `approvals/policy.ts`). Un
 * courriel de plus de 300 caractères d'un envoi ainsi réglé ne s'autorise donc pas non plus depuis
 * Slack ou Teams : la personne décide dans Escouade. C'est voulu. Restreindre cette garde à Docs ou
 * à l'invitation rouvrirait le trou : un courriel coupé d'un type fermé redeviendrait autorisable
 * sans avoir été lu.
 *
 * Une telle action n'arrive pas en carte ({@link approvalCard}) : le contrat `confirm_write`
 * d'OpenTag n'a pas de carte sans bouton d'autorisation, et un clic sur ce bouton repeint la carte
 * en « Approved » et consomme la décision avant qu'Escouade ne réponde. `decideFromCard` garde la
 * même règle pour une carte envoyée avant ce changement.
 *
 * Escouade (#471) : c'est aussi toute action dont la raison porte un avertissement à lire avant de
 * décider (`readReasonFirst`), car la carte de la messagerie ne montre pas la raison. Aujourd'hui, la
 * carte d'un partage privé dont un même contenu a peut-être déjà été envoyé : l'autoriser d'ici
 * pourrait le faire partir une seconde fois sans que la personne en soit prévenue. Escouade (#1492) :
 * et celle d'un envoi de la messagerie dont un même courriel est parti, ou peut-être parti, qui ne se
 * décide déjà pas ici (`usesMailSender`).
 *
 * Escouade (#822) : c'est enfin toute action d'un ordinateur, fermée ou non (`ownApprovalTool` :
 * l'ordinateur d'un collègue IA, `computer_*`, ou un dossier de l'ordinateur de l'agent, `host/*`),
 * que la carte de la messagerie ne montre pas en entier. Sa carte dans Escouade montre ses textes en
 * entier (`cardLimitsOf`, #804) : une commande, une adresse, un texte tapé, le contenu d'un fichier.
 * Celle de la messagerie les coupait à 300 caractères, et « Autoriser une fois » y lançait quand même
 * l'action entière. Elle se décide donc dans Escouade, comme une action fermée ; la refuser reste
 * possible ici. Une action ordinaire d'une application connectée garde le choix de #104 : même
 * coupée, elle arrive en carte.
 *
 * Escouade (#819) : l'adresse qu'ouvrira un lien suivi compte aussi, car la carte la montre
 * (`followedAddress`, que seule une action d'un ordinateur porte) : `shownWholeInChat` la lit dans la
 * cible. Un lien suivi ne s'autorise d'ici que si son adresse y tient en entier.
 *
 * Escouade (#750) : c'est aussi tout envoi reconnu (`recognizedSend` : un envoi, un partage, une
 * publication, un identifiant), même quand l'administrateur a rouvert sa catégorie (« Les membres
 * choisissent ») et que sa carte n'est donc pas fermée. Le même prédicat fait montrer son texte en
 * entier dans Escouade (`publicApproval`). Avant, un courriel d'une catégorie rouverte arrivait coupé
 * à 300 caractères, et « Autoriser une fois » l'envoyait entier.
 */
function notDecidedInChat(
  action: ApprovalCandidate & { policy?: ApprovalPolicyOutcome },
): boolean {
  // #1286. Ni l'adresse d'expédition ni l'autorisation sans elle ne sortent
  // de la carte privée. La garde vaut aussi pour les anciennes cartes.
  if (usesMailSender(action.toolRef)) return true;
  if (action.policy?.readReasonFirst === true) return true;
  if (ownApprovalTool(action.toolRef))
    return !shownWholeInChat(
      action.args,
      action.toolRef,
      undefined,
      action.target,
    );
  const readWhole =
    action.policy?.closed === true || recognizedSend(action) !== undefined;
  if (
    placesNotionPage(action.toolRef) &&
    readWhole &&
    !shownWholeInChat(action.args, action.toolRef, action.notionDestination)
  )
    return true;
  return readWhole && !shownWholeInChat(action.args);
}

/**
 * Escouade (#511, point 3) : la demande telle qu'elle se décide maintenant. L'avertissement d'un
 * partage privé dont un même contenu a peut-être déjà été envoyé, et son `readReasonFirst`, se lisent
 * ici, au moment de la carte comme à celui de la décision, et non seulement tels que la demande les a
 * reçus à son ouverture : une carte déjà dans Slack ou Teams qui devient « à avertir » ne s'y autorise
 * plus. Escouade (#524, point 4) : quel que soit le nombre de demandes ouvertes depuis l'envoi.
 * Escouade (#1492) : de même l'envoi de la messagerie dont un même courriel est parti, ou peut-être
 * parti (`avecEnvoiIdentique`). Il ne se décide déjà pas ici (`usesMailSender`) ; son
 * `readReasonFirst` l'en garderait aussi.
 */
async function decidedNow<
  T extends Awaited<ReturnType<PairedApprovals["store"]["get"]>>,
>(deps: OpenTagAgentDeps, ownerUserId: string, id: string, record: T) {
  const store = deps.approvals?.store;
  const others = (await store?.list?.(ownerUserId)) ?? [];
  const lecteur = store?.servedLike
    ? { servedLike: store.servedLike.bind(store) }
    : {};
  return avecEnvoiIdentique(
    lecteur,
    ownerUserId,
    await withUsedBeforeWarning(
      lecteur,
      ownerUserId,
      { ...record, id },
      others,
    ),
    others,
  );
}

/**
 * The approval card for Slack or Teams, or, when the action is decided only in Escouade
 * ({@link notDecidedInChat}), the text that says so in place of a card. Null when there is nothing
 * to show.
 */
async function approvalCard(
  deps: OpenTagAgentDeps,
  binding: DeliveryBinding,
  approvalId: string,
): Promise<
  | { interrupt: ReturnType<typeof confirmWriteInterrupt> }
  | { text: string }
  | null
> {
  if (!deps.approvals) return null;
  let record: Awaited<ReturnType<PairedApprovals["store"]["get"]>>;
  try {
    record = await decidedNow(
      deps,
      binding.ownerUserId,
      approvalId,
      await deps.approvals.store.get(binding.ownerUserId, approvalId),
    );
  } catch {
    return null;
  }
  if (
    record.status !== "pending" ||
    record.action.threadId !== binding.threadId
  )
    return null;
  const bot = await deps.store.botIdentity(record.action.botId);
  if (notDecidedInChat(record.action))
    return {
      text: `${bot?.name ?? "Votre collègue IA"} attend votre validation pour une action que cette messagerie ne peut pas montrer en entier : décidez dans ${productName()}, sur la page du collègue IA, dont la carte en montre davantage.`,
    };
  const interrupt = confirmWriteInterrupt({
    approvalId,
    // In the words the approval card in OpenBot uses, never the tool's id ("Your Bot: computer_click").
    action: `${bot?.name ?? "Your Bot"} wants to ${approvalPhrase(record.action)}`,
    approver: `${binding.transport}:${binding.identity}`,
    effect: record.action.effect,
    // The approvals preview already redacts secrets and private content.
    // Escouade (#819) : la cible aussi, d'où vient l'adresse d'un lien suivi, masquée de même.
    fields: approvalFields(
      approvalPreview(record.action.args),
      record.action.toolRef,
      approvalPreview(record.action.notionDestination),
      approvalPreview(record.action.target),
    ),
    allowAlways: offersStandingRule(record.action),
  });
  return { interrupt };
}

async function decideFromCard(
  deps: OpenTagAgentDeps,
  resume: NonNullable<ReturnType<typeof resumeFromInput>>,
): Promise<{ text: string }> {
  if (resume.invalid)
    return {
      text: "That approval answer could not be read, so nothing was decided.",
    };
  if (!deps.approvals)
    return {
      text: `Approvals from chat are unavailable on this deployment. Decide on the Bot's page in ${productName()}.`,
    };
  const person = parseChannelUser(resume.by);
  if (!person)
    return {
      text: `This approval card did not say who answered it, so nothing was decided. Update OpenTag, or decide on the Bot's page in ${productName()}.`,
    };
  // The clicker is mapped exactly like a message sender; OpenTag already refused anyone but the
  // named approver, and OpenBot then decides only as that binding's owner.
  const binding = await ownedBinding(deps, person);
  if (!binding)
    return {
      text: "You are not linked to this approval's owner, so nothing was decided.",
    };
  let record: Awaited<ReturnType<PairedApprovals["store"]["get"]>>;
  try {
    record = await deps.approvals.store.get(
      binding.ownerUserId,
      resume.approvalId,
    );
  } catch {
    return {
      text: "That approval is not yours or no longer exists, so nothing was decided.",
    };
  }
  if (record.action.threadId !== binding.threadId)
    return {
      text: "That approval belongs to another conversation, so nothing was decided.",
    };
  if (record.status !== "pending")
    return {
      text: `That approval was already decided. Check its result in ${productName()}.`,
    };
  /*
   * Escouade (#511, point 3) : un avertissement que cette carte ne montre pas, lu au moment de la
   * décision. Une carte arrivée ici avant qu'un même partage privé parte ne l'avait pas : elle ne
   * l'autorise plus, et renvoie vers Escouade, dont la carte le montre. Refuser reste possible ici.
   */
  if (resume.confirmed) {
    const now = await decidedNow(
      deps,
      binding.ownerUserId,
      resume.approvalId,
      record,
    );
    if (now.action.policy?.readReasonFirst === true)
      return {
        text: `Cette demande porte un avertissement que cette carte ne montre pas, donc rien n'a été décidé : lisez-le et décidez dans ${productName()}.`,
      };
  }
  /*
   * Escouade : toute action fermée, y compris un type que l'administrateur a réglé sur « Demander à
   * chaque fois », toute action d'un ordinateur (#822) et tout envoi reconnu, même d'une catégorie
   * rouverte (#750), ne s'autorise ici que si cette carte l'a montrée en entier, alors qu'elle coupe
   * au-delà de dix lignes et de 300 caractères ({@link notDecidedInChat}). Sinon la personne
   * autoriserait ce qu'elle n'a pas lu : elle décide dans Escouade, dont la carte en montre davantage
   * (2 000 caractères par texte, le texte entier pour une action d'un ordinateur ou un envoi
   * reconnu). Une telle action n'arrive plus en carte ; cette garde vaut pour une carte envoyée avant.
   * Refuser reste possible ici.
   */
  if (resume.confirmed && notDecidedInChat(record.action))
    return {
      text: `Cette carte ne peut pas montrer en entier ce que vous autoriseriez, donc rien n'a été décidé : décidez dans ${productName()}.`,
    };
  // An older card may still offer "Always allow" on a check-in task's approval: that is once.
  const decision: ApprovalDecision = !resume.confirmed
    ? "deny"
    : resume.always && offersStandingRule(record.action)
      ? "allow_always"
      : "allow_once";
  try {
    await deps.approvals.decide(
      binding.ownerUserId,
      resume.approvalId,
      decision,
    );
  } catch (error) {
    /*
     * Escouade (#909, onzième lot) : le registre a refusé la ligne d'une autorisation, qui n'est pas
     * enregistrée, et la demande attend toujours. La messagerie a déjà repeint sa carte et consommé
     * la réponse : la personne décide dans Escouade. Avant, elle lisait que le tour n'avait pas pu
     * finir. Un refus, lui, se fait même registre en panne.
     */
    if (!(error instanceof TraceRefuseeError)) throw error;
    journaliserLeRefus(error);
    return {
      text: `Rien n'a été décidé, même si cette carte affiche une réponse : le registre d'audit n'a pas pu l'inscrire. La demande attend toujours. Décidez dans ${productName()}, sur la page du collègue IA.`,
    };
  }
  const bot = await deps.store.botIdentity(record.action.botId);
  const name = bot?.name ?? "Your Bot";
  // Escouade (#1845) : le collègue IA ne reprend qu'une fois toutes les cartes de son message
  // répondues. Décidée, celle-ci ne change plus : la phrase tient même si la lecture échoue.
  const autre = await deps.approvals.store.tour
    ?.autreCarteEnAttente(binding.ownerUserId, resume.approvalId)
    .catch(() => false);
  const suite = autre
    ? `${name} will continue once every action it asked about has your answer.`
    : `${name} is continuing and will send its result here.`;
  return {
    text:
      decision === "deny"
        ? `Denied. ${name} won't ${approvalPhrase(record.action)}.${autre ? ` ${suite}` : ""}`
        : `${decision === "allow_always" ? "Always allowed" : "Allowed once"}. ${suite}`,
  };
}

/**
 * Hand a verified Slack event to the responsibilities lane, for the linked owner's own Bot. Only
 * for a bound sender: an unlinked person names no owner, so their events fire nobody's triggers.
 * Never fails the chat turn; a trigger problem is logged where an operator can find it.
 */
async function feedSlackTriggers(
  deps: OpenTagAgentDeps,
  sender: NonNullable<ReturnType<typeof senderFromContext>>,
  event: { type: SlackTriggerEvent["type"]; text?: string },
) {
  if (
    sender.transport !== "slack" ||
    !sender.event ||
    !sender.conversationId ||
    !/^[A-Z0-9]{2,32}$/.test(sender.realm)
  )
    return;
  // The managed Channel does not expose Slack's own `ts`, so the delivery time stands in for it.
  const now = Math.floor(Date.now() / 1000);
  try {
    await (deps.ingestSlack ?? ingestSlackEvent)({
      teamId: sender.realm,
      eventId: sender.event,
      eventTime: now,
      type: event.type,
      channelId: sender.conversationId,
      userId: sender.identity,
      ts: `${now}.000000`,
      ...(event.text ? { text: event.text.slice(0, 40_000) } : {}),
      ...(event.type === "reaction_added" && sender.reaction
        ? { reaction: sender.reaction }
        : {}),
    });
  } catch (error) {
    /*
     * Escouade (#549) : un évènement que le registre n'a pas pu inscrire n'est pas rangé, et il est
     * perdu. Il arrive par OpenTag, qui a déjà répondu à Slack : rien ne le renvoie. Le refus part au
     * journal (`changement-refuse-sans-trace`). Et ni l'un ni l'autre ne recopie une requête.
     */
    if (error instanceof TraceRefuseeError) journaliserLeRefus(error);
    console.error(
      JSON.stringify({
        type: "opentag-slack-trigger-error",
        errorType: error instanceof Error ? error.name : "UnknownError",
        message:
          error instanceof Error
            ? reasonWithoutStatement(error).slice(0, 200)
            : undefined,
      }),
    );
  }
}

/** The sender's enabled binding, only while its owner still has that conversation and Bot. */
async function ownedBinding(
  deps: OpenTagAgentDeps,
  person: { transport: ChatTransport; realm: string; identity: string },
) {
  const binding = await deps.store.findBinding(
    person.transport,
    person.realm,
    person.identity,
  );
  if (!binding) return null;
  const scope = await deps.scopeFor(
    binding.ownerUserId,
    binding.channelId,
    binding.agentId,
  );
  return scope?.threadId === binding.threadId ? binding : null;
}
