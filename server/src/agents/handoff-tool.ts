/**
 * The tool one Bot uses to hand work to another.
 *
 * Offered beside a Bot's granted tools rather than through a new transport, so which Bots may reach
 * which other Bots is an ordinary grant an administrator makes. A Bot with no such grant is offered
 * nothing and cannot address anybody, which is the correct default.
 *
 * WHAT IT TAKES IS TYPED, and that is the one place this departs from the obvious build. The natural
 * shape is `message_bot(target, message)` and free text is the commonest way a multi-agent system
 * goes quietly wrong: the receiving Bot infers the intent, re-derives the constraints and guesses
 * what shape of answer was wanted, and when it guesses wrong it does not fail, it returns something
 * else confidently. Naming the parts costs the asking model a little effort and removes most of that.
 */

import {
  HANDED_OVER,
  HANDOFF_MAYBE_LOST,
} from "@openbot/shared/handoff-markers";
import { productName } from "@openbot/shared/product-name";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import {
  approvalBeingCarriedOut,
  isApprovalRecheck,
} from "../approvals/service";
import {
  ApprovalAlreadyAnsweredError,
  type ApprovalGate,
  ApprovalNeedsConversationError,
  ApprovalRefusedError,
  currentApprovalContext,
} from "../approvals/types";
import {
  type AuditEventInput,
  type AuditStore,
  PERSON_INITIATOR,
  recordAuditEvent,
} from "../audit";
import type { Database } from "../db/client";
import { workItems } from "../db/schema";
import { REFUSAL_MARKER } from "../plugins/tools";
import { journaliserLeRefus, TraceRefuseeError } from "../trace-obligatoire";
import {
  type CheckPrivateShare,
  PRIVATE_SHARE_TOOL_REF,
  type PrivateShareInput,
  type ShareAudience,
} from "../proactive/private-share";
import type { RunAssertion } from "./callback-token";
import {
  ESCALATE_TOOL,
  type EscalationRoute,
  escalationRefusedRow,
  escalationTool,
  PUT_TO,
  partsShared,
} from "./escalation";
import {
  HANDOFF_KIND,
  type HandoffCaps,
  type HandoffDesk,
  handoffRefusedRow,
} from "./handoff";
import type { HandoffWork } from "./handoff-runner";

/** What the model is offered. One name, so a transcript can find every hop by searching for it. */
export const HANDOFF_TOOL = "message_bot";

const parameters = z.object({
  bot: z
    .string()
    .describe(
      "The name of the Bot to hand this to, as it appears in the roster",
    ),
  task: z
    .string()
    .describe("What you are asking that Bot to do, in a sentence or two"),
  constraints: z
    .string()
    .optional()
    .describe(
      "Anything that bounds the work: a date range, a system to look in, a rule it must not break",
    ),
  expecting: z
    .string()
    .optional()
    .describe(
      "What a good answer looks like coming back: a list, a number, a recommendation with reasons",
    ),
});

/**
 * The Bots this run may ask, as the model is offered them: the `bot` field becomes a choice between
 * their names rather than a blank it has to fill in.
 *
 * Left to guess, a model asked to "ask the Knowledge Bot" sent "Knowledge Bot", was refused, called
 * `list_bots` and tried again, and the person watched a red Blocked step for a Bot that was there all
 * along. A Bot whose name another reachable Bot shares is offered by its id, which is exact.
 *
 * Only what is OFFERED. A call is still read with the plain string schema and resolved by the desk,
 * so a remote Bot holding an older schema, or a model that strays from the list, reaches the same
 * resolution and the same refusals rather than a validation error.
 */
function offeredParameters(reachable: readonly { id: string; name: string }[]) {
  const counts = new Map<string, number>();
  for (const bot of reachable)
    counts.set(
      bot.name.toLowerCase(),
      (counts.get(bot.name.toLowerCase()) ?? 0) + 1,
    );
  const choices = reachable.map((bot) =>
    (counts.get(bot.name.toLowerCase()) ?? 0) > 1 ? bot.id : bot.name,
  );
  const [first, ...rest] = choices;
  if (first === undefined) return parameters;
  return parameters.extend({
    bot: z
      .enum([first, ...rest])
      .describe(
        `The Bot to hand this to. The ones you can ask: ${choices.join(", ")}`,
      ),
  });
}

/**
 * The tool, for a run that is allowed to have it.
 *
 * Returns nothing when this deployment has switched handoff off, so a Bot in that deployment is not
 * offered a tool whose every call would be refused. A model offered a tool it may never use spends
 * attention on it and tells the person it tried.
 */
export function handoffTool(options: {
  desk: HandoffDesk;
  /** The run doing the asking, as this deployment signed it. */
  from: RunAssertion;
  /** Whether this Bot has been granted anybody at all. */
  hasSomebodyToAsk: boolean;
  maxDepth: number;
  /** How many Bots one run may address. Zero switches it off as surely as a depth of zero. */
  maxPerRun: number;
  /**
   * The Bots it may ask, granted and visible to the person, for the schema the model is offered.
   * Absent leaves `bot` a free string, which is how a call from a remote Bot's callback is read.
   */
  reachable?: readonly { id: string; name: string }[];
  /**
   * The person's approval gate. Delegation is an action like any other: custom rules, auto-review
   * and "ask before" apply to handing work to another Bot, as Grok Bot reviews subagent launches.
   */
  approvalGate?: ApprovalGate;
  /**
   * Escouade (#394) : où s'inscrit un relais que la porte des validations refuse. Celui que la
   * personne refuse à la carte l'est avec sa décision, par le magasin des validations. Escouade
   * (#399) : et un relais que le partage privé refuse avant sa carte.
   */
  auditStore?: AuditStore;
  privateShare?: PrivateShareGate;
  /** Escouade (#1907) : l'accord de ce partage même, en cours d'exécution (`apresAccord`). */
  accordExecute?: string;
}): GrantedTool | null {
  const {
    desk,
    from,
    hasSomebodyToAsk,
    maxDepth,
    maxPerRun,
    reachable,
    approvalGate,
    auditStore,
    privateShare,
  } = options;
  /*
   * Both zeros mean the same thing, and both have to be checked here.
   *
   * A run allowed to go no Bots deep and a run allowed to address no Bots are the same deployment
   * decision from two directions, and only one of them was closing the door. With a fan-out cap of
   * zero the tool was still offered, every call was refused by the desk, and the model spent
   * attention on it and told the person it had tried and failed, which reads as the deployment being
   * broken rather than as it being switched off.
   */
  if (maxDepth <= 0 || maxPerRun <= 0 || !hasSomebodyToAsk) return null;
  /*
   * Not offered to a run that is already as deep as this deployment allows.
   *
   * The desk refuses it anyway, so this is about what the model is shown rather than about the
   * boundary. A Bot at the cap that can see the tool will reach for it, be told no, and often tell
   * the person it tried and failed, which reads as the deployment being broken rather than as it
   * working.
   */
  if ((from.depth ?? 0) >= maxDepth) return null;

  return {
    name: HANDOFF_TOOL,
    ref: `bot/${HANDOFF_TOOL}`,
    description:
      "Hand a piece of work to another Bot in this workspace and let it answer for itself. " +
      "Use this when the work needs a role you do not have. The other Bot's answer appears later " +
      "in this conversation, under its own name, so do not wait for it or repeat what it will say: " +
      "tell them who you have asked and what for. If the work is yours to do, do it, and if it needs a " +
      "person's judgement rather than another Bot's, ask the person instead.",
    parameters: reachable ? offeredParameters(reachable) : parameters,
    execute: async (args: unknown) => {
      const parsed = parameters.safeParse(args);
      if (!parsed.success) {
        return "That handoff was not sent: name the Bot and say what you are asking it to do.";
      }
      // A Bot naming itself is the one being asked. Told so before anybody is asked to approve it.
      const self = await desk.addressesSelf?.(from, parsed.data.bot);
      if (self) return self;
      if (approvalGate) {
        /*
         * Escouade (#586) : la porte lit la tâche, et son relecteur automatique en écrit une raison
         * libre. Vers une autre personne, ou dans le doute (comme `agent.handoff_offered`, #560), la
         * ligne `approval.evaluated` n'en garde rien : seul un relais vers un collègue IA privé de la
         * même personne garde sa raison. Un bureau qui ne sait pas le dire, ou qui lève, compte comme
         * un doute.
         */
        const memePersonne = desk.memePersonne
          ? await desk
              .memePersonne(from, parsed.data.bot)
              .then((meme) => meme === true)
              .catch(() => false)
          : false;
        try {
          const approval = await approvalGate({
            actorId: from.actorId,
            botId: from.botId,
            toolRef: `bot/${HANDOFF_TOOL}`,
            effect: "delegate",
            scope: parsed.data.bot,
            args: parsed.data,
            target: { bot: parsed.data.bot },
            // Escouade (#587) : la raison gardée porte sa marque, pour le lecteur du registre.
            ...(memePersonne
              ? { ownerOnly: true }
              : { contenuPourAutrui: true }),
            continuation: currentApprovalContext(),
            /*
             * Escouade (#394) : refusé par la personne à la carte, le relais est un refus de relais
             * comme ceux du bureau, dans la vue « Refusés ». La reprise d'un refus ne relance pas cet
             * outil : la ligne est écrite avec la décision, une fois, comme pour un ordinateur ou une
             * application (`declined`).
             */
            declined: handoffRefusedRow(
              from,
              parsed.data.bot,
              "person_declined",
            ),
          });
          // A decided hand-off or a replayed result: the work was dealt with, so it is not sent again.
          if (approval && "replay" in approval)
            return typeof approval.replay === "string"
              ? approval.replay
              : JSON.stringify(approval.replay);
        } catch (error) {
          if (error instanceof ApprovalRefusedError) {
            /*
             * Escouade (#394) : refusé à la porte, un relais que la personne a déjà refusé dans cette
             * conversation, ou qui l'attend déjà, est inscrit aussi. Deux réponses n'inscrivent rien
             * de nouveau, comme ailleurs (`plugin-store/calls.ts`, `computer/gateway.ts`) : la même
             * demande déjà répondue, inscrite à sa réponse, et l'appel qui doit revenir par une
             * conversation.
             */
            if (
              auditStore &&
              !(error instanceof ApprovalNeedsConversationError) &&
              !(error instanceof ApprovalAlreadyAnsweredError)
            )
              await recordAuditEvent(
                auditStore,
                handoffRefusedRow(from, parsed.data.bot, "approval"),
              );
            return `That handoff was not sent: ${error.message}`;
          }
          // A pending approval suspends the run through the normal AG-UI interrupt.
          throw error;
        }
      }
      /*
       * Work handed to ANOTHER person's Bot carries the owner's private conversation to someone else,
       * so the owner has to have allowed it. Checked before anything is sent; nothing is sent while
       * it waits or after a no.
       */
      const audience = await privateShare?.audienceFor(from, parsed.data.bot);
      /** Escouade (#511, point 1) : l'accord à usage unique que ce relais a pris, s'il en a pris un. */
      let claimed: { approvalId: string } | undefined;
      let audienceLabel: string | undefined;
      if (privateShare && audience) {
        /*
         * Escouade (#409) : validations activées, ce relais est l'exécution de l'accord que la
         * personne vient de donner à sa carte. Le partage privé demande alors son propre accord, au
         * propriétaire, par sa propre demande, qui retient celui du relais : sa reprise fera partir
         * ce même relais, sans que l'accord du relais vaille accord du partage.
         */
        const accord = approvalBeingCarriedOut();
        const permission = await sharePermission(privateShare, {
          from,
          audience,
          origin: { kind: "private_conversation" },
          ...(options.accordExecute
            ? { accordExecute: options.accordExecute }
            : {}),
          ...(accord && !options.accordExecute
            ? {
                actionRetenue: {
                  approvalId: accord.approvalId,
                  actionDigest: accord.digest,
                },
              }
            : {}),
          content: [
            parsed.data.task,
            parsed.data.constraints,
            parsed.data.expecting,
          ],
          refused: "That handoff was not sent",
          /*
           * Escouade (#399) : refusé au partage privé, le relais est un refus de relais comme ceux du
           * bureau et de la porte (#394), dans la vue « Refusés ». La ligne nomme le collègue IA
           * demandé, jamais la tâche : rien de la conversation privée n'entre au registre.
           */
          refusedRow: (reason) =>
            handoffRefusedRow(from, parsed.data.bot, reason),
          ...(auditStore ? { auditStore } : {}),
        });
        if (typeof permission === "string") return permission;
        claimed = permission.claimed;
        audienceLabel = audience.label;
      }
      /**
       * Escouade (#511, point 1 ; #524, points 2 et 3) : un relais tombé ou refusé après la prise de
       * l'accord. La ligne au registre et l'avis au propriétaire ; vrai si l'avis est parti.
       */
      const lostClaim = (
        gate: PrivateShareGate,
        taken: { approvalId: string },
      ) =>
        lostAfterAccord(gate, {
          from,
          kind: "handoff",
          approvalId: taken.approvalId,
          ...(audienceLabel ? { label: audienceLabel } : {}),
          ...(auditStore
            ? {
                auditStore,
                row: handoffLostRow(from, parsed.data.bot, taken.approvalId),
              }
            : {}),
        });
      let outcome: Awaited<ReturnType<HandoffDesk["send"]>>;
      try {
        outcome = await desk.send({
          from,
          target: parsed.data.bot,
          envelope: {
            task: parsed.data.task,
            ...(parsed.data.constraints
              ? { constraints: parsed.data.constraints }
              : {}),
            ...(parsed.data.expecting
              ? { expecting: parsed.data.expecting }
              : {}),
          },
          // Escouade (#560) : la ligne `agent.handoff_offered` nomme l'accord qu'il a pris.
          ...(claimed ? { privateShareApproval: claimed.approvalId } : {}),
        });
      } catch (error) {
        /*
         * Escouade (#511, point 1) : LE BUREAU TOMBE APRÈS LA PRISE DE L'ACCORD. L'« Autoriser une
         * fois » est inscrit au nom de cet appel (`useOnce`) avant l'envoi, et ne servira plus : rien
         * ne repart. Sans rien de plus, rien n'était inscrit au registre, et dans un tour sans
         * personne, nul ne l'apprenait. Une ligne `agent.handoff_failed`, qui nomme le collègue IA
         * demandé et l'accord, jamais la tâche ni ce que le bureau a levé (une requête peut porter
         * le contenu) ; un avis au propriétaire ; et une réponse au collègue IA. Hors d'un accord
         * pris, l'erreur remonte comme avant.
         *
         * Escouade (#549, question 6) : un relais que le registre n'a pas pu inscrire n'est pas parti.
         * Le refus part au journal, et le collègue IA l'apprend par le résultat de l'outil, comme pour
         * une relance (`bot.follow_up_scheduled`).
         */
        const sansTrace = error instanceof TraceRefuseeError;
        if (sansTrace) journaliserLeRefus(error);
        if (!claimed || !privateShare) {
          if (sansTrace)
            return "That handoff was not sent: the audit trail couldn't record it, so nothing was handed over. Tell the person, and try again in a moment.";
          throw error;
        }
        // Escouade (#524, point 3) : « averti » seulement si l'avis est parti.
        return handoffLostAfterAccord(await lostClaim(privateShare, claimed));
      }
      /*
       * Escouade (#524, point 2) : LE BUREAU REFUSE APRÈS LA PRISE DE L'ACCORD (`ok: false`). L'accord
       * a servi à cet appel et ne servira plus, comme pour une panne du bureau : la même ligne au
       * registre, le même avis au propriétaire. Le bureau a écrit sa propre ligne de refus
       * (`agent.handoff_refused`, avec son motif) ; celle-ci nomme l'accord dépensé. L'accord n'est
       * pas rendu : un refus `duplicate` dit qu'un relais identique existe déjà, parti ou en file.
       */
      if (!outcome.ok && claimed && privateShare)
        return `${outcome.refusal} ${accordSpent(await lostClaim(privateShare, claimed))}`;

      /*
       * A refusal comes back as a sentence, not an exception.
       *
       * The asking Bot is mid-run with a person waiting. A throw ends the run with nothing said,
       * which reads to the person as the Bot ignoring them; the refusal is in the audit trail either
       * way, and the model is owed something it can say out loud.
       */
      return outcome.ok
        ? `${HANDED_OVER}${outcome.toName}. It has not replied yet: its answer arrives later as a separate message in this conversation. End your turn now with one sentence telling the person you asked it and what for, and do not answer on its behalf. Anything you say is its answer before then would be made up, even if you know the answer yourself.`
        : outcome.refusal;
    },
  };
}

/**
 * The private-information check for a handoff, supplied by the process. `audienceFor` answers null
 * for a Bot the owner's own, and otherwise names the other person who will read the work.
 */
export type PrivateShareGate = {
  check: CheckPrivateShare;
  audienceFor: (
    from: RunAssertion,
    target: string,
  ) => Promise<ShareAudience | null>;
  /**
   * Who besides the owner would read an `ask_person` question from this run, and where the run's
   * content came from. Null when only the owner reads it, which is the ordinary case.
   */
  questionAudience?: (from: RunAssertion) => Promise<{
    audience: ShareAudience;
    origin: PrivateShareInput["origin"];
  } | null>;
  /**
   * Escouade (#511, point 1) : l'avis au propriétaire d'un envoi tombé après la prise de son accord,
   * dans la conversation de ce run et, si elle y est liée, dans Slack ou Teams
   * (`noticeToOwner` dans ./coordination-wiring.ts). Absent, seule la ligne du registre le dit.
   * Escouade (#524, point 3) : vrai si l'avis est parti, c'est-à-dire écrit dans la conversation.
   */
  avertirLeProprietaire?: (
    from: RunAssertion,
    notice: { id: string; text: string },
  ) => Promise<boolean>;
};

/**
 * Escouade (#511, point 1) : ce que lit le collègue IA quand le bureau des relais tombe après que son
 * relais a pris l'accord du propriétaire. Peut-être parti : le bureau a pu tomber avant comme après
 * avoir mis le relais en file. Escouade (#524, point 3) : « The owner has been told » seulement si
 * l'avis au propriétaire est parti ; sinon, le collègue IA le lui dit lui-même.
 */
export function handoffLostAfterAccord(told: boolean): string {
  return `${HANDOFF_MAYBE_LOST} the owner's permission for it was used, then sending it failed. It is not to be sent again on that permission. ${told ? OWNER_TOLD : OWNER_NOT_TOLD}`;
}
const OWNER_TOLD = "The owner has been told, and can ask for it again.";
const OWNER_NOT_TOLD =
  "The owner could not be told: tell them, so they can check and ask for it again.";
/** Escouade (#511, point 1) : la phrase d'un relais perdu, quand l'avis au propriétaire est parti. */
export const HANDOFF_LOST_AFTER_ACCORD = handoffLostAfterAccord(true);
/** Escouade (#524, point 3) : la même, quand l'avis n'a pas pu partir. */
export const HANDOFF_LOST_NOT_TOLD = handoffLostAfterAccord(false);
/**
 * Escouade (#524, point 2) : ce que le collègue IA lit après le refus du bureau, qui suit la prise de
 * l'accord : l'accord a servi à cet appel, et rien ne repart dessus.
 */
export function accordSpent(told: boolean): string {
  return `The owner's permission for this handoff was used by this call, so it is not to be sent again on that permission. ${told ? OWNER_TOLD : OWNER_NOT_TOLD}`;
}

/**
 * Escouade (#511, point 1) : l'avis au propriétaire, sans rien du contenu. `label` est le nom du
 * collègue IA demandé tel que l'annuaire le résout (`audienceFor`), jamais tel que le modèle l'a écrit.
 */
export function lostAfterAccordNotice(input: {
  kind: "handoff" | "question";
  label?: string;
}): string {
  return input.kind === "handoff"
    ? `Le relais vers ${input.label ?? "le collègue IA d'une autre personne"} que vous aviez autorisé n'est peut-être pas parti : l'envoi a échoué juste après l'usage de votre accord. Votre accord ne servira plus, et rien ne repart de lui-même : vérifiez auprès de son destinataire, et redemandez-le si besoin.`
    : "La question que vous aviez autorisée n'a peut-être été posée à personne : l'envoi a échoué juste après l'usage de votre accord. Votre accord ne servira plus, et rien ne repart de lui-même : redemandez-la si besoin.";
}

/**
 * Escouade (#511, point 1) : la ligne d'un relais tombé après la prise de l'accord du partage privé.
 * « Ne s'est pas fait » (`agent.handoff_failed`), comme un relais que le bureau n'a jamais livré.
 */
function handoffLostRow(
  from: RunAssertion,
  target: string,
  approvalId: string,
): AuditEventInput {
  return {
    eventType: "agent.handoff_failed",
    targetType: "agent",
    targetId: from.botId,
    ...(from.actorId ? { actorUserId: from.actorId } : {}),
    ...(from.initiator ? { initiator: from.initiator } : {}),
    payload: {
      bot: from.botId,
      from: from.botId,
      target: target.slice(0, 120),
      run: from.runId,
      depth: from.depth ?? 0,
      reason: "private_share_send_failed",
      approval: approvalId,
    },
  };
}

/**
 * Escouade (#511, point 1) : un envoi tombé après la prise de l'accord. La ligne au registre, quand
 * l'appelant en a une à écrire, puis l'avis au propriétaire. Ni l'une ni l'autre ne fait tomber
 * l'outil : le collègue IA lit encore ce qu'il en est. Escouade (#524, point 3) : vrai si l'avis est
 * parti ; faux sans avis branché, quand la conversation n'est plus là, ou quand l'avis a levé.
 */
async function lostAfterAccord(
  gate: PrivateShareGate,
  input: {
    from: RunAssertion;
    kind: "handoff" | "question";
    approvalId: string;
    label?: string;
    auditStore?: AuditStore;
    row?: AuditEventInput;
  },
): Promise<boolean> {
  if (input.auditStore && input.row)
    await recordAuditEvent(input.auditStore, input.row).catch((error) =>
      console.error(
        JSON.stringify({
          type: "private-share-lost-send-audit-error",
          error: error instanceof Error ? error.name : typeof error,
        }),
      ),
    );
  try {
    return (
      (await gate.avertirLeProprietaire?.(input.from, {
        id: `partage-perdu:${input.approvalId}:${input.from.runId}`,
        text: lostAfterAccordNotice(input),
      })) === true
    );
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "private-share-lost-send-notice-error",
        error: error instanceof Error ? error.name : typeof error,
      }),
    );
    return false;
  }
}

/**
 * Escouade (#399) : pourquoi le partage privé a refusé un relais, tel que sa ligne
 * `agent.handoff_refused` le dit. `private_share_denied` : le propriétaire l'a refusé à la carte.
 * `private_share_not_shown_whole` : refusé avant la carte, qui ne montrerait pas le texte en entier
 * (#217). Les mêmes mots que `mcp.call_rejected` pour un envoi par application (`plugin-store/calls.ts`).
 */
export type PrivateShareRefusal =
  | "private_share_denied"
  | "private_share_not_shown_whole";

/**
 * Asks the private-share check and turns a hold into what the tool answers. An object means go
 * ahead, naming the one-time permission it took, if it took one (Escouade, #511). A turn nobody is watching waits durably and resumes on the decision; a person's own turn is
 * answered, so the model tells them what it is waiting for.
 */
async function sharePermission(
  gate: PrivateShareGate,
  input: {
    from: RunAssertion;
    audience: ShareAudience;
    origin: PrivateShareInput["origin"];
    content: (string | undefined)[];
    refused: string;
    /**
     * Escouade (#399) : la ligne d'un refus de ce partage, par motif. Escouade (#409) : celle d'un
     * relais (`handoffRefusedRow`) ou d'une question (`escalationRefusedRow`). Absente, rien n'est
     * inscrit.
     */
    refusedRow?: (reason: PrivateShareRefusal) => AuditEventInput;
    auditStore?: AuditStore;
    /** Escouade (#409) : l'accord du relais en cours d'exécution, que ce partage retient. */
    actionRetenue?: PrivateShareInput["actionRetenue"];
    /** Escouade (#942) : l'accord de cette question, en cours d'exécution. */
    accordExecute?: string;
    /** Escouade (#610) : une question, que le refus d'un texte trop long dit de raccourcir. */
    question?: true;
  },
): Promise<string | { claimed?: { approvalId: string } }> {
  const continuation = currentApprovalContext();
  const verdict = await gate.check({
    ownerUserId: input.from.actorId,
    botId: input.from.botId,
    audience: input.audience,
    content: input.content.filter(Boolean).join("\n\n"),
    origin: input.origin,
    ...(continuation ? { continuation } : {}),
    ...(input.actionRetenue ? { actionRetenue: input.actionRetenue } : {}),
    ...(input.accordExecute ? { accordExecute: input.accordExecute } : {}),
    ...(input.question ? { question: true as const } : {}),
    /*
     * Escouade (#399) : refusé par le propriétaire à la carte, le partage est inscrit avec sa
     * décision, une fois, par le magasin des validations. La reprise d'un refus ne relance pas cet
     * outil, et la même demande rejouée ensuite est refusée sans rien de nouveau à inscrire.
     */
    ...(input.refusedRow
      ? { declined: input.refusedRow("private_share_denied") }
      : {}),
  });
  // Escouade (#511, point 1) : avec l'accord à usage unique qu'il vient de prendre, s'il en a pris un.
  if (verdict.status === "allowed")
    return verdict.claimed ? { claimed: verdict.claimed } : {};
  // Escouade (#458) : déjà parti sur l'accord du propriétaire. Rien ne repart, et ce n'est pas un
  // refus : aucune ligne.
  if (verdict.status === "sent") return verdict.message;
  if (verdict.status === "denied") {
    /*
     * Escouade (#399) : refusé avant toute carte, parce qu'elle ne montrerait pas le texte en
     * entier (#217) : aucune décision de la personne ne l'inscrira, l'outil l'inscrit ici. Les
     * autres refus n'inscrivent rien de nouveau : la même demande déjà refusée à sa carte, inscrite
     * avec la décision, et l'envoi hors de toute conversation où demander, comme à la porte des
     * validations (#394, `ApprovalNeedsConversationError`).
     */
    if (
      input.refusedRow &&
      input.auditStore &&
      verdict.refusal === "not_shown_whole"
    )
      await recordAuditEvent(
        input.auditStore,
        input.refusedRow("private_share_not_shown_whole"),
      );
    return `${input.refused}: ${verdict.message}`;
  }
  const initiator = continuation?.initiator;
  if (initiator && initiator.kind !== "person") throw verdict.suspension;
  /*
   * Escouade (#471) : la personne a déjà autorisé ce partage, rejoué avant la reprise de son accord.
   * Le collègue IA ne lui dit pas qu'il attend sa permission, ne la lui redemande pas, et ne renvoie
   * pas avant que la reprise le lui demande.
   */
  if (verdict.alreadyAllowed)
    return `${input.refused} yet: ${verdict.message} The person has already allowed it: do not ask for their permission again, and do not send it again before you are told to.`;
  return `${input.refused} yet: ${verdict.message} Tell the person you are waiting for their permission on your page in ${productName()}.`;
}

/** Re-exported so callers of this module do not need to know where it is declared. */
export { HANDED_OVER };

export type CoordinationRunAuthority = {
  /** Resolve the current actor and Bot visibility, rather than trusting their former access. */
  canUseBot: (run: RunAssertion) => Promise<boolean>;
  /** The actor's current membership and the source thread's actual Bot. */
  sourceThread: (run: RunAssertion) => Promise<{ botId: string } | null>;
  /** Read the signed claim by key; active must use the database clock and exclude finished work. */
  delegationFor: (claim: NonNullable<RunAssertion["handoff"]>) => Promise<{
    work: HandoffWork;
    owner: string;
    active: boolean;
  } | null>;
};

/* ROOT INITIATORS a handed-over run may trace back to — a person, the deployment itself,
 * or something that named an id when it kicked the work off. A handoff's own initiator is
 * layered on top of this union below, carrying one of these roots as its optional origin. */
const rootInitiator = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("person") }),
  z.object({ kind: z.literal("deployment") }),
  z.object({ kind: z.literal("routine"), id: z.string().min(1) }),
  z.object({ kind: z.literal("responsibility"), id: z.string().min(1) }),
  z.object({ kind: z.literal("memory"), id: z.string().min(1) }),
]);

export const delegatedWork = z.object({
  fromBotId: z.string().min(1),
  toBotId: z.string().min(1),
  actorId: z.string().min(1),
  threadId: z.string().min(1),
  runId: z.string().min(1),
  depth: z.number().int().nonnegative(),
  task: z.string(),
  initiator: z
    .union([
      rootInitiator,
      z.object({
        kind: z.literal("handoff"),
        id: z.string().min(1),
        origin: rootInitiator.optional(),
      }),
    ])
    .optional(),
});

/** Only the current database-clock lease holder may make new coordination calls during delivery. */
export async function readCoordinationHandoffClaim(
  database: Database,
  claim: NonNullable<RunAssertion["handoff"]>,
): ReturnType<CoordinationRunAuthority["delegationFor"]> {
  const [row] = await database
    .select({ payload: workItems.payload })
    .from(workItems)
    .where(
      and(
        eq(workItems.kind, HANDOFF_KIND),
        eq(workItems.key, claim.key),
        eq(workItems.claimedBy, claim.owner),
        isNull(workItems.finishedAt),
        sql`${workItems.leaseUntil} > now()`,
      ),
    )
    .limit(1);
  if (!row) return null;
  const parsed = delegatedWork.safeParse(row.payload);
  if (!parsed.success)
    throw new Error("The active handoff claim has invalid work context.");
  return { work: parsed.data, owner: claim.owner, active: true };
}

/** Escouade (#942, #1907) : refusé après l'accord, parce que les droits ont changé depuis. */
const RELAIS_PLUS_AUTORISE =
  "That was not sent: its conversation is no longer available to this Bot and person.";

/**
 * Escouade (#942) : un relais fini, dont une question attendait un accord. Le bail ne compte plus. Tout
 * le reste est relu : la personne a toujours accès au collègue appelé, elle est toujours membre de la
 * conversation, et peut encore y écrire. Un collègue sans relais signé n'a rien à faire ici.
 */
export async function authoriseApresRelais(
  run: RunAssertion,
  authority: Pick<CoordinationRunAuthority, "canUseBot" | "sourceThread"> & {
    lectureSeule: (threadId: string, actorId: string) => Promise<boolean>;
  },
): Promise<boolean> {
  if (!run.handoff || !run.threadId || !(await authority.canUseBot(run)))
    return false;
  if (!(await authority.sourceThread(run))) return false;
  return !(await authority.lectureSeule(run.threadId, run.actorId));
}

/** Direct runs own their source; delegated runs prove a currently leased hop into that source. */
export async function authoriseCoordinationRun(
  run: RunAssertion,
  authority: CoordinationRunAuthority,
): Promise<boolean> {
  if (!run.threadId || !(await authority.canUseBot(run))) return false;
  const source = await authority.sourceThread(run);
  if (!source) return false;
  if (!run.handoff) return (run.depth ?? 0) === 0 && source.botId === run.botId;
  const claim = await authority.delegationFor(run.handoff);
  if (!claim?.active || claim.owner !== run.handoff.owner) return false;
  const work = claim.work;
  const workInitiator = work.initiator ?? PERSON_INITIATOR;
  const runInitiator = run.initiator ?? PERSON_INITIATOR;
  return (
    work.toBotId === run.botId &&
    work.actorId === run.actorId &&
    work.threadId === run.threadId &&
    work.depth === (run.depth ?? 0) &&
    workInitiator.kind === runInitiator.kind &&
    ("id" in workInitiator ? workInitiator.id : undefined) ===
      ("id" in runInitiator ? runInitiator.id : undefined)
  );
}

/** Shared definitions and execution for built-in runs and authenticated remote callbacks. */
export function createCoordinationTools(options: {
  desk: HandoffDesk;
  caps: HandoffCaps;
  botsReachableFrom: (botId: string) => Promise<readonly string[]>;
  /** The Bots a run may ask, granted and visible to its person, by id and name. See `reachable`. */
  addressableBots?: (
    from: RunAssertion,
  ) => Promise<readonly { id: string; name: string }[]>;
  route: EscalationRoute;
  auditStore: AuditStore;
  authoriseRun: (run: RunAssertion) => Promise<boolean>;
  /**
   * Escouade (#942) : ce collègue IA, appelé en relais, peut-il encore poser une question dans la
   * conversation du relais, une fois le bail rendu ? Relu sur les droits du moment. Absent : jamais.
   */
  authoriseApresRelais?: (run: RunAssertion) => Promise<boolean>;
  approvalGate?: ApprovalGate;
  privateShare?: PrivateShareGate;
  /**
   * Escouade (#771) : une instance à services. La question que seule la personne de la conversation
   * lit n'y garde au registre que sa longueur, comme celle que d'autres liraient. Absent : l'instance
   * n'a pas de services.
   */
  servicesEnabled?: boolean;
}) {
  const asking = (from: RunAssertion, accordExecute?: string): GrantedTool => {
    const tool = escalationTool({
      from,
      route: options.route,
      auditStore: options.auditStore,
      servicesEnabled: options.servicesEnabled === true,
    });
    const gate = options.privateShare;
    if (!gate?.questionAudience) return tool;
    const questionAudience = gate.questionAudience;
    return {
      ...tool,
      /*
       * A question that would reach somebody besides the owner, a group conversation or a shared
       * channel, carries the owner's private work to them, so it waits for the owner's permission
       * like a handoff to another person's Bot. Nothing is put to anybody while it waits.
       *
       * Escouade (#585) : TOUT LE TEXTE QUI PART, PAS SEULEMENT LA QUESTION. Ses décisions (`parts` :
       * titres, questions, réponses proposées) partent avec elle et se lisent dans le groupe. Elles
       * passent donc par le même contrôle, et le refus d'un texte que la carte ne montrerait pas en
       * entier (#217) les lit aussi : un secret dans une seule réponse proposée fait refuser la
       * question avant la carte. Sinon, la carte les montre, et l'accord ne vaut que pour elles. La
       * question et son pourquoi restent en tête, tels qu'avant : sans décisions, le texte contrôlé,
       * et donc son empreinte, ne change pas.
       */
      execute: async (args: unknown) => {
        const reach = await questionAudience(from);
        if (reach) {
          const input = (args ?? {}) as { question?: unknown; why?: unknown };
          const permission = await sharePermission(gate, {
            from,
            audience: reach.audience,
            origin: reach.origin,
            content: [
              typeof input.question === "string" ? input.question : undefined,
              typeof input.why === "string" ? input.why : undefined,
              ...partsShared(args),
            ],
            refused: "That was not put to anybody",
            /*
             * Escouade (#610) : trop longue pour la carte, la question se repose plus courte, en
             * une fois. Le refus d'une réponse de groupe trop longue invite à la découper, ce
             * qu'une question ne doit pas faire (`QUESTION_TOO_LONG`, proactive/private-share.ts).
             */
            question: true,
            ...(accordExecute ? { accordExecute } : {}),
            /*
             * Escouade (#409) : retenue par le partage privé, la question est un refus, comme un
             * relais (#399) : `agent.escalation_refused`, dans la vue « Refusés ». La ligne ne garde
             * ni la question ni son pourquoi.
             */
            refusedRow: (reason) => escalationRefusedRow(from, reason),
            auditStore: options.auditStore,
          });
          if (typeof permission === "string") return permission;
          const claimed = permission.claimed;
          if (claimed) {
            /*
             * Escouade (#511, point 1) : LA ROUTE TOMBE APRÈS LA PRISE DE L'ACCORD. La question n'est
             * posée à personne et l'accord ne servira plus. L'outil des questions l'inscrit déjà
             * (`agent.escalation_failed`) ; le propriétaire en est averti ici. Seulement quand la
             * route a levé : un refus qu'elle rend (la même question déjà posée et close) n'est pas
             * un envoi perdu.
             */
            let fell = false;
            const text = await escalationTool({
              from,
              route: async (question) => {
                try {
                  return await options.route(question);
                } catch (error) {
                  fell = true;
                  throw error;
                }
              },
              auditStore: options.auditStore,
              // Escouade (#524, point 1) : la ligne d'une route tombée ne garde rien du contenu.
              privateShareApproval: claimed.approvalId,
              // Escouade (#560) : ni celle d'une question posée.
              readByOthers: true,
            }).execute(args);
            if (fell)
              await lostAfterAccord(gate, {
                from,
                kind: "question",
                approvalId: claimed.approvalId,
              });
            return text;
          }
          /*
           * Escouade (#560) : partie sans accord à usage unique, parce qu'une règle « Agir sans
           * demander » l'a laissée passer, ou que la question vient d'un canal que ces mêmes
           * personnes lisent déjà, elle est lue d'autres personnes tout autant : ses lignes ne gardent
           * ni la question ni son pourquoi.
           */
          return escalationTool({
            from,
            route: options.route,
            auditStore: options.auditStore,
            readByOthers: true,
          }).execute(args);
        }
        return tool.execute(args);
      },
    };
  };
  /** Le relais tel que l'appelle un schéma déjà offert : le bureau vérifie droits et plafonds. */
  const relaisDirect = (from: RunAssertion, accordExecute?: string) =>
    handoffTool({
      desk: options.desk,
      from,
      hasSomebodyToAsk: true,
      maxDepth: Number.POSITIVE_INFINITY,
      maxPerRun: Number.POSITIVE_INFINITY,
      ...(options.approvalGate ? { approvalGate: options.approvalGate } : {}),
      auditStore: options.auditStore,
      ...(options.privateShare ? { privateShare: options.privateShare } : {}),
      ...(accordExecute ? { accordExecute } : {}),
    });
  return {
    /** Escouade (#1907) : un relais fini a-t-il encore droit à sa conversation ? */
    relaisPermis: async (run: RunAssertion) =>
      (await options.authoriseApresRelais?.(run)) === true,
    async toolsForRun(from: RunAssertion): Promise<GrantedTool[]> {
      // Offered only when `call` would accept it: a group peer turn at depth 1 holds no handoff
      // claim, so every call from it was refused and audited. `call` still checks, for stale schemas.
      if (!(await options.authoriseRun(from))) return [];
      const canHandOn =
        options.caps.maxDepth > 0 &&
        options.caps.maxPerRun > 0 &&
        (from.depth ?? 0) < options.caps.maxDepth;
      const hasSomebodyToAsk =
        canHandOn && (await options.botsReachableFrom(from.botId)).length > 0;
      // A list that cannot be read leaves the field a free string; the desk still decides.
      const reachable = hasSomebodyToAsk
        ? await options.addressableBots?.(from).catch(() => undefined)
        : undefined;
      const passing = canHandOn
        ? handoffTool({
            desk: options.desk,
            from,
            hasSomebodyToAsk,
            ...(reachable && reachable.length > 0 ? { reachable } : {}),
            ...options.caps,
            ...(options.approvalGate
              ? { approvalGate: options.approvalGate }
              : {}),
            auditStore: options.auditStore,
            ...(options.privateShare
              ? { privateShare: options.privateShare }
              : {}),
          })
        : null;
      return passing ? [passing, asking(from)] : [asking(from)];
    },
    /**
     * Escouade (#942, #1907) : LA QUESTION, OU LE RELAIS, D'UN COLLÈGUE APPELÉ EN RELAIS, PARTIS SUR
     * L'ACCORD LUI-MÊME. Le relais finit avant la réponse de la personne, et son bail ne se rouvre pas :
     * le collègue appelé ne peut donc ni refaire l'appel, ni le renvoyer comme le fait un collègue de la
     * conversation (`PRIVATE_SHARE_SEND_AGAIN`). L'appel part ici, tel que la carte l'a montré, une fois.
     *
     * L'autorité est l'accord en cours d'exécution, lu ici et non reçu, avec le relais signé que garde
     * la demande. Rien d'autre ne s'ouvre : la porte des validations et le contrôle du partage ne
     * laissent passer que l'action de cet accord, et le bureau des relais applique ses plafonds.
     */
    async apresAccord(input: {
      name: string;
      args: Record<string, unknown>;
      run: RunAssertion;
    }): Promise<{ text: string; isError: boolean } | null> {
      const name = input.name.replace(/^bot\//, "");
      if (name !== HANDOFF_TOOL && name !== ESCALATE_TOOL) return null;
      const accord = approvalBeingCarriedOut();
      // La vérification d'avant l'accord s'arrête à la porte, que seul un relais traverse.
      const verification =
        isApprovalRecheck() &&
        name === HANDOFF_TOOL &&
        options.approvalGate !== undefined;
      if (
        (!accord && !verification) ||
        !input.run.handoff ||
        !(await options.authoriseApresRelais?.(input.run))
      )
        return { text: RELAIS_PLUS_AUTORISE, isError: true };
      // L'accord est celui du partage, sans accord du relais à côté : c'est lui qui fait partir l'envoi.
      const duPartage =
        accord?.toolRef === PRIVATE_SHARE_TOOL_REF && !accord.retenue
          ? accord.approvalId
          : undefined;
      const tool =
        name === ESCALATE_TOOL
          ? asking(input.run, duPartage)
          : relaisDirect(input.run, duPartage);
      if (!tool)
        throw new Error("The coordination tool could not be constructed.");
      const text = await tool.execute(input.args);
      return {
        text,
        isError: !text.startsWith(name === HANDOFF_TOOL ? HANDED_OVER : PUT_TO),
      };
    },
    async call(input: {
      name: string;
      args: Record<string, unknown>;
      run: RunAssertion;
    }): Promise<{ text: string; isError: boolean } | null> {
      const name = input.name.replace(/^bot\//, "");
      if (name !== HANDOFF_TOOL && name !== ESCALATE_TOOL) return null;
      if (!(await options.authoriseRun(input.run))) {
        const text = `${REFUSAL_MARKER} This run no longer has permission to coordinate work in this conversation.`;
        await recordAuditEvent(options.auditStore, {
          eventType: "mcp.callback_refused",
          targetType: "agent",
          targetId: input.run.botId,
          actorUserId: input.run.actorId,
          ...(input.run.initiator ? { initiator: input.run.initiator } : {}),
          payload: {
            bot: input.run.botId,
            run: input.run.runId,
            tool: name,
            reason: "coordination_scope_refused",
          },
        });
        return { text, isError: true };
      }
      // Availability only controls offered schemas. A stale remote schema still reaches the desk,
      // which performs and audits the live grant and cap checks with the original signed depth.
      const tool =
        name === HANDOFF_TOOL ? relaisDirect(input.run) : asking(input.run);
      if (!tool)
        throw new Error("The coordination tool could not be constructed.");
      const text = await tool.execute(input.args);
      const isError = !text.startsWith(
        name === HANDOFF_TOOL ? HANDED_OVER : PUT_TO,
      );
      return { text: isError ? `${REFUSAL_MARKER} ${text}` : text, isError };
    },
  };
}
