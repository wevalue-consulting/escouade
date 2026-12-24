import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import type { HeadlessTool } from "@openbot/toolkit/headless-tools";
import { z } from "zod";
import type { RunAssertion } from "../agents/callback-token";
import { ESCALATE_TOOL } from "../agents/escalation";
import { HANDOFF_TOOL } from "../agents/handoff-tool";
import { relaisDeLAction } from "../agents/reponse-apres-relais";
import type { AuditInitiator } from "../audit";
import {
  GristWriteRefusal,
  PluginRefusedError,
} from "../plugins/plugin-store/model";
import { PRIVATE_SHARE_SEND_AGAIN } from "../proactive/private-share";
import { eventOf, withEvent } from "./event";
import { confirmedAddition, confirmedAdditionIds } from "./grist-add";
import { confirmedUpdate, isConfirmedUpdate } from "./grist-update";
import { mailOf, withMail } from "./mail";
import { approvalBeingCarriedOut, isApprovalRecheck } from "./service";
import {
  type ApprovalAction,
  type ApprovalCandidate,
  type ApprovalContinuation,
  ApprovalRefusedError,
  parseApprovalContinuation,
} from "./types";

/** Les outils qui passent par la coordination, et non par un connecteur. */
const COORDINATION: ReadonlySet<string> = new Set([
  ESCALATE_TOOL,
  HANDOFF_TOOL,
]);

/** What carrying out an approved action needs from the deployment. Injected so it can be tested. */
export type ApprovedActionDependencies = {
  /** The conversation the action came from, if this Bot and person can still reach it. */
  sourceFor(run: {
    actorId: string;
    botId: string;
    threadId: string;
    runId: string;
    depth: number;
    initiator: AuditInitiator;
    handoff?: RunAssertion["handoff"];
  }): Promise<unknown>;
  gate(candidate: ApprovalCandidate): Promise<unknown>;
  computerTools(
    actorId: string,
    botId: string,
    initiator: AuditInitiator,
  ): Promise<HeadlessTool[]>;
  hostTools(input: {
    actorId: string;
    botId: string;
    initiator: AuditInitiator;
  }): GrantedTool[];
  callTool(input: {
    ref: string;
    args: Record<string, unknown>;
    botId: string;
    actorId: string;
    initiator: AuditInitiator;
    credentialActorId?: string;
    /** Escouade (#601) : run by the gate as the call goes out; see `callTool`. */
    beforeVendorCall?: () => Promise<void>;
    /** The conversation the approved action was asked in, as the live call would have known it. */
    threadId?: string;
  }): Promise<{ text: string; isError: boolean; note?: string }>;
  /**
   * Whose connected account a call goes out on: the live call path's rule (the asker's own, through
   * somebody else's Team Bot only with their consent, never the owner's since #601), applied again
   * here so an approved call does not go out on the approver's own account instead.
   */
  credentialActorFor(
    actorId: string,
    botId: string,
    ref: string,
  ): Promise<string>;
  /**
   * Escouade (#601) : spends the teammate's one-time consent that `credentialActorFor` only read,
   * once the approved call has passed its gates and goes out. See `spendOneTimeConsent` in
   * team-bots/team-bots.ts. Required with `credentialActorFor`: wired without it, a one-time
   * consent would never be spent.
   */
  spendOneTimeConsent(
    actorId: string,
    botId: string,
    ref: string,
  ): Promise<void>;
  /** A hand-off or question tool (`bot/...`), run as the coordination tools run it live. */
  coordinationCall(input: {
    name: string;
    args: Record<string, unknown>;
    run: RunAssertion;
  }): Promise<{ text: string; isError: boolean } | null>;
  /**
   * Escouade (#942, #1907) : la question ou le relais d'un collègue IA appelé en relais, partis sur
   * l'accord en cours d'exécution (`apresAccord`, agents/handoff-tool.ts).
   */
  apresAccord?(input: {
    name: string;
    args: Record<string, unknown>;
    run: RunAssertion;
  }): Promise<{ text: string; isError: boolean } | null>;
  /**
   * Escouade (#1907) : la personne et le collègue IA appelé ont-ils encore droit à la conversation du
   * relais (`authoriseApresRelais`, agents/handoff-tool.ts) ?
   */
  relaisPermis?(run: RunAssertion): Promise<boolean>;
  /** The signed run carried in the continuation, so a resumed hand-off keeps its original depth. */
  readRun?(forwardedProps: unknown): RunAssertion | null;
  /** `vendorAnswer` : la note du connecteur (#651) va après l'enveloppe. */
  answer(result: { text: string; isError: boolean; note?: string }): string;
  privateShareToolRef: string;
  refusalMarker: string;
  personInitiator: AuditInitiator;
};

/**
 * Carry out one approved action as its own tool would have, so the action's own gate sees the
 * approval and lets it through. Also run under `validateReentry`, where that gate reports the action
 * it would have asked about instead of acting.
 */
export function createApprovedActionExecutor(deps: ApprovedActionDependencies) {
  return async (action: ApprovalAction): Promise<unknown> => {
    const snapshot: ApprovalContinuation = parseApprovalContinuation(
      action.continuation,
    );
    const initiator = snapshot.initiator ?? deps.personInitiator;
    const forwarded = snapshot.forwardedProps;
    const lu =
      forwarded && typeof forwarded === "object" && "openbotRun" in forwarded
        ? (deps.readRun?.(forwarded.openbotRun) ?? null)
        : null;
    /** The signed run this action was asked in, when it is this Bot's and this person's. */
    const signed =
      lu && lu.actorId === action.actorId && lu.botId === action.botId
        ? lu
        : null;
    /*
     * Escouade (#942, #1907) : une action demandée par un collègue IA appelé en relais. Il travaille
     * dans un fil à lui, qu'aucune conversation ne porte ; la sienne est celle du relais signé. Cherchée
     * sans lui, elle ne se trouvait jamais, et rien de ce que la personne autorisait n'était fait.
     */
    const relais = relaisDeLAction(action, lu);
    const source = await deps.sourceFor({
      actorId: action.actorId,
      botId: action.botId,
      threadId: relais?.threadId ?? action.threadId,
      runId: action.runId,
      depth: 0,
      initiator,
      ...(relais ? { handoff: relais.handoff } : {}),
    });
    if (!source)
      throw new ApprovalRefusedError(
        "That conversation is no longer available to this Bot and person.",
      );
    /*
     * Escouade (#1907) : le bail du relais ne compte plus, les droits du moment, si. Relus à la
     * vérification comme à l'exécution, avant que l'accord serve.
     */
    if (relais && deps.relaisPermis && !(await deps.relaisPermis(relais)))
      throw new ApprovalRefusedError(
        "That conversation is no longer available to this Bot and person.",
      );
    /** A hand-off or question, run as the coordination tools run it live, with its signed run. */
    const coordination = async () => {
      const run: RunAssertion = signed ?? {
        actorId: action.actorId,
        botId: action.botId,
        runId: action.runId,
        threadId: action.threadId,
        depth: 0,
        initiator,
      };
      const args = z.record(z.string(), z.unknown()).parse(snapshot.args);
      const answered =
        relais && deps.apresAccord
          ? await deps.apresAccord({
              name: snapshot.toolName,
              args,
              run: relais,
            })
          : await deps.coordinationCall({
              name: snapshot.toolName,
              args,
              run,
            });
      if (!answered)
        throw new ApprovalRefusedError(
          "That coordination tool is no longer available.",
        );
      if (answered.isError) throw new ApprovalRefusedError(answered.text);
      return answered.text;
    };
    // A private-information share the person allowed: the approval is the whole action, and the Bot
    // is told to send again, which the share check then passes. Gated so re-entry validation sees it.
    if (action.toolRef === deps.privateShareToolRef) {
      await deps.gate({
        actorId: action.actorId,
        botId: action.botId,
        toolRef: action.toolRef,
        effect: action.effect,
        scope: action.scope,
        args: action.args,
        target: action.target,
        continuation: snapshot,
      });
      /*
       * Escouade (#409) : le partage d'un relais validé, demandé à l'exécution de l'accord du relais.
       * La reprise a vérifié cet accord (`accordRetenu` dans ./service.ts) : ce même relais part
       * maintenant, tel que la personne l'a autorisé. La porte des validations ne le laisse passer
       * qu'à l'empreinte de cet accord, recalculée sur l'appel repris ; sinon elle le redemande, et
       * rien ne part. Sans accord vérifié, le collègue IA renvoie, comme pour tout partage.
       */
      if (approvalBeingCarriedOut()?.retenue) return coordination();
      // Escouade (#942, #1907) : le relais est fini, son collègue ne peut plus renvoyer : l'accord envoie
      // la question, ou le nouveau relais. Un autre partage (un envoi par application) se renvoie.
      if (relais && deps.apresAccord && COORDINATION.has(snapshot.toolName))
        return coordination();
      // Escouade (#458) : cette réponse, telle quelle, rend l'accord utilisable par un seul envoi.
      return PRIVATE_SHARE_SEND_AGAIN;
    }
    const computer = await deps.computerTools(
      action.actorId,
      action.botId,
      initiator,
    );
    if (snapshot.toolName.startsWith("computer_")) {
      const tool = computer.find(
        (tool) => tool.definition.name === snapshot.toolName,
      );
      if (!tool)
        throw new ApprovalRefusedError(
          "That computer tool is no longer available.",
        );
      return tool.execute(snapshot.args, {
        toolCallId: snapshot.toolCallId,
        signal: new AbortController().signal,
      });
    }
    if (snapshot.toolName.startsWith("host_")) {
      const tool = deps
        .hostTools({ actorId: action.actorId, botId: action.botId, initiator })
        .find((tool) => tool.name === snapshot.toolName);
      if (!tool)
        throw new ApprovalRefusedError(
          "That host tool is no longer available.",
        );
      const result = await tool.execute(snapshot.args);
      if (result.startsWith(deps.refusalMarker))
        throw new ApprovalRefusedError(result);
      return result;
    }
    const args = z.record(z.string(), z.unknown()).parse(snapshot.args);
    // A hand-off is not a connector call: sent to the connector path, it was refused as not
    // granted, so "Allow once" on a hand-off could never be carried out.
    if (action.toolRef.startsWith("bot/")) return coordination();
    // A refused call (the grant was removed, a teammate's consent is missing) is an answer for the
    // Bot. Left as the connector's own error, the approval sweep retried it until it gave up.
    let result: { text: string; isError: boolean };
    try {
      // The re-check stops at the gate before the call is made: it neither resolves the account nor
      // spends a teammate's one-time consent, which the real run then needs. Escouade (#601) : the
      // real run spends it as its call goes out, past the gate, and not before.
      const recheck = isApprovalRecheck();
      const credentialActorId = recheck
        ? action.actorId
        : await deps.credentialActorFor(
            action.actorId,
            action.botId,
            action.toolRef,
          );
      const spend = recheck ? undefined : deps.spendOneTimeConsent;
      result = await deps.callTool({
        ref: action.toolRef,
        args,
        botId: action.botId,
        actorId: action.actorId,
        initiator,
        ...(credentialActorId === action.actorId ? {} : { credentialActorId }),
        ...(spend
          ? {
              beforeVendorCall: () =>
                spend(action.actorId, action.botId, action.toolRef),
            }
          : {}),
        // Carried explicitly: an approved call may run from a sweep, long after its run ended.
        threadId: action.threadId,
      });
    } catch (error) {
      if (error instanceof GristWriteRefusal)
        throw new ApprovalRefusedError(error.message, error.outcome);
      if (error instanceof PluginRefusedError)
        throw withMail(new ApprovalRefusedError(error.message), mailOf(error));
      throw error;
    }
    const mail = mailOf(result);
    if (result.isError) throw withMail(new Error(result.text), mail);
    const content = deps.answer(result);
    if (mail) return withMail({ content }, mail);
    const event = eventOf(result);
    if (event) return withEvent({ content }, event);
    const added = confirmedAdditionIds(result);
    if (added) return confirmedAddition({ content }, added);
    return isConfirmedUpdate(result) ? confirmedUpdate({ content }) : content;
  };
}
