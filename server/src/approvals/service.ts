import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  ALREADY_WAITING,
  APPROVED_IN_PROGRESS,
  CARD_UNAVAILABLE,
  DECLINED_BY_PERSON,
  HANDLED_BY_PERSON,
  NOT_DONE,
  notCarriedOut,
  notDoneOnRecheck,
  OUTCOME_UNKNOWN,
  WITHDRAWN_APPROVALS_OFF,
  WITHDRAWN_RULE_ALLOWS,
} from "@openbot/shared/approval-outcomes";
import { addressedTo, readConnectPrompt } from "@openbot/shared/connect-prompt";
import {
  GRIST_ADD,
  GRIST_UPDATE,
  type GristUpdateOutcome,
} from "@openbot/shared/grist-update";
import { personError } from "@openbot/shared/person-messages";
import { productName } from "@openbot/shared/product-name";
import { isMailDraft } from "@openbot/shared/tool-name";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { ThreadBusyError } from "@openbot/toolkit/lease";
import {
  avecChaine,
  chaineDuRun,
  propsAvecChaine,
  sansChaine,
} from "../agents/chaine";
import { retraitDeConsultation } from "../agents/retrait-consultation";
import { withSourceThread } from "../agents/source-thread";
import { PERSON_INITIATOR } from "../audit";
import { DOCS_API_PATH, DRIVE_API_PATH } from "../plugins/lasuite";
import { documentIdSegment, documentLink } from "../plugins/lasuite-docs";
import { longDocsPreview } from "../plugins/lasuite-docs-card";
import { itemLink } from "../plugins/lasuite-drive";
import {
  PRIVATE_SHARE_TOOL_REF,
  withUsedBeforeWarning,
} from "../proactive/private-share";
import { estEcritureGrist, historiqueGrist } from "../runtime/historique-grist";
import { journaliserLeRefus, TraceRefuseeError } from "../trace-obligatoire";
import { isMarkedUntrusted } from "../untrusted-content";
import type { ResultatsDuFil } from "./etat-des-appels";
import type { ParolesDepuis } from "./paroles-depuis";
import { eventContent, eventResult, reviewedEvent } from "./event";
import { additionResult, reviewedAddition } from "./grist-add";
import {
  confirmedContent,
  GRIST_RECEIPT_UNAVAILABLE,
  type GristOrganizationsOf,
  gristAccess,
  gristModeChanged,
  isConfirmedUpdate,
  reviewedUpdate,
  updateResult,
} from "./grist-update";
import {
  mailContent,
  mailOf,
  mailRefusedBeforeUse,
  reviewedMail,
  usesMailSender,
} from "./mail";
import { destinatairesDe, estUneReponse } from "./destinataires-ecrits";
import { avecEnvoiIdentique } from "./envoi-identique";
import { directLinksInText } from "./outside-content";
import {
  decideAction,
  effectiveHostCommandPolicy,
  type ReviewModel,
  recognizedSend,
  ruleMatches,
} from "./policy";
import type { ApprovalQuestions } from "./questions";
import { outcomePourLeRegistre } from "./raison-au-registre";
import {
  APPROVAL_DECISIONS,
  type ApprovalAction,
  ApprovalAlreadyAnsweredError,
  type ApprovalCandidate,
  type ApprovalContinuation,
  type ApprovalConversationGrant,
  type ApprovalDecision,
  ApprovalNotFoundError,
  type ApprovalPermit,
  type ApprovalPolicyOutcome,
  type ApprovalPreferences,
  type ApprovalRecord,
  ApprovalRefusedError,
  type ApprovalResult,
  type ApprovalRule,
  type ApprovalRuleAuthoring,
  type ApprovalRuleInput,
  type ApprovalStore,
  type ApprovalTeamSettings,
  approvalAction,
  approvalPreview,
  cardLimitsOf,
  currentApprovalContext,
  type HostCommandPolicy,
  parseApprovalContinuation,
  parseApprovalResult,
  WHOLE_TEXT_LIMITS,
  withApprovalContext,
} from "./types";
import { avecLesVoisines, type ResultatVoisin } from "./un-seul-tour";

// The sentences a Bot is told about a step it did not carry out live with their person-facing
// versions (shared/approval-outcomes.ts), so the app translates exactly what is sent here.
export {
  ALREADY_WAITING,
  DECLINED_BY_PERSON,
  HANDLED_BY_PERSON,
  OUTCOME_UNKNOWN,
  WITHDRAWN_APPROVALS_OFF,
  WITHDRAWN_RULE_ALLOWS,
};
/** Why a change in a check-in task waits for the person, on its card where they decide it. */
export const TASK_ASKS =
  "Tasks started from a check-in ask before every change.";

/** Snapshot ids and element refs change on every page read; the action they point at does not. */
const VOLATILE = new Set(["snapshotId", "ref", "toolCallId", "signal"]);
function stable(value: unknown, depth = 0): unknown {
  if (depth > 6 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value))
    return value.map((entry) => stable(entry, depth + 1));
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !VOLATILE.has(key))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, entry]) => [key, stable(entry, depth + 1)]),
  );
}
/**
 * #2169 : le même courriel, proposé dans le fil d'un courriel reçu ou hors de lui, reste le même : il ne
 * s'ouvre pas deux fois, et un refus vaut pour les deux. L'empreinte de l'accord, elle, lit ces champs.
 */
function argsSansLeFil({ toolRef, args }: ApprovalCandidate): unknown {
  if (!usesMailSender(toolRef) || !args || typeof args !== "object")
    return args;
  const {
    replyToUid: _uid,
    replyToFolder: _dossier,
    replyToMessage: _origine,
    ...courriel
  } = args as Record<string, unknown>;
  return courriel;
}
export function equivalenceOf(candidate: ApprovalCandidate): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        candidate.actorId,
        candidate.botId,
        candidate.toolRef,
        candidate.effect,
        candidate.scope,
        // Both: a connector, host or hand-off target names the tool, not the call, so the target
        // alone made every later call to that tool "the same" as one the person declined.
        stable(candidate.target),
        stable(argsSansLeFil(candidate)),
        // Which mailbox: a denial of a send from one account says nothing about another.
        ...(candidate.account ? [candidate.account] : []),
      ]),
    )
    .digest("hex");
}
/** Escouade (#586) : la phrase fixe, à sa place depuis #587 (./raison-au-registre.ts). */
export { RAISON_NON_GARDEE } from "./raison-au-registre";

/** The call a verdict is about, for the trail, so its request pairs with it (see `recordDecision`). */
const callOf = (continuation: ApprovalContinuation | undefined) =>
  continuation?.runId && continuation.toolCallId
    ? {
        call: {
          runId: continuation.runId,
          toolCallId: continuation.toolCallId,
        },
      }
    : {};
const userTurnsOf = (continuation: ApprovalContinuation | undefined) =>
  (continuation?.messages ?? []).filter((message) => message.role === "user")
    .length;

const executionAuthority = new AsyncLocalStorage<{
  approvalId: string;
  digest: string;
  owner: string;
  /**
   * Escouade (#409) : l'accord que cette demande a retenu (`actionRetenue`), vérifié par `resume`.
   * La porte le reconnaît à son empreinte, comme celui de la demande reprise, et à rien d'autre.
   */
  retenue?: { approvalId: string; digest: string };
}>();
/**
 * Escouade (#409) : l'action validée en cours d'exécution, s'il y en a une, telle que `resume` l'a
 * reprise : son identifiant et son empreinte. Un contrôle qui demande un second accord au cours de
 * cette exécution (le partage privé d'un relais) le nomme dans sa propre demande, qui prend alors sa
 * propre clé : celle de l'appel est déjà prise par cet accord. `retenue` : l'accord que la demande
 * reprise a retenu, quand `resume` l'a vérifié (`accordRetenu`).
 */
export function approvalBeingCarriedOut():
  | {
      approvalId: string;
      digest: string;
      retenue?: { approvalId: string; digest: string };
    }
  | undefined {
  const authority = executionAuthority.getStore();
  return authority
    ? {
        approvalId: authority.approvalId,
        digest: authority.digest,
        ...(authority.retenue ? { retenue: { ...authority.retenue } } : {}),
      }
    : undefined;
}
const validationProbe = new AsyncLocalStorage<{ action?: ApprovalAction }>();
/**
 * Whether this call is an approved action's re-check, which only asks the gate what it would decide.
 * Anything with a side effect of its own (spending a one-time consent) must wait for the real run.
 */
export const isApprovalRecheck = () => validationProbe.getStore() !== undefined;
class ApprovalValidated extends HeadlessToolSuspension {
  constructor() {
    super("The action was checked before execution.", {
      kind: "approval_validation",
    });
  }
}
export type ApprovalResumeDependencies = {
  /**
   * Whether the deployment still lets this Bot run for this person (Use Bots, the model allowlist).
   * Asked before anything else, so a refused action is never carried out, and final: the Bot cannot
   * answer the result either, so the request ends with the refusal saved and no continuation.
   */
  refusal?(action: ApprovalAction): Promise<string | null>;
  /** Ferme les attentes du refus, sans exécuter l'action ni reprendre le tour. */
  closeRefusal?(approvalId: string, reason: string): Promise<void>;
  /** Resolve the target again and recheck current policy/grants; never trust approval as authority. */
  validate(action: ApprovalAction): Promise<ApprovalAction>;
  execute(action: ApprovalAction): Promise<unknown>;
  /**
   * Escouade (#1845) : si le run qui a ouvert la demande tourne encore. Une carte peut être répondue
   * avant que sa voisine ne soit ouverte, dans le même pas : tant que ce run n'a pas fini, on ne
   * sait pas si elle est la dernière.
   */
  runEnCours?(run: { threadId: string; runId: string }): boolean;
  /** Persist this deterministic tool result and resume its canonical conversation. */
  continue(input: {
    approvalId: string;
    messageId: string;
    continuation: ApprovalContinuation;
    result: { content: string; error?: string };
    /** Escouade (#1845) : la suite porte aussi les résultats d'autres cartes du même message. */
    reunie?: boolean;
  }): Promise<void>;
};
export type ApprovalService = ReturnType<typeof createApprovalService>;

type SuiteOrigins = { docsOrigin?: string; driveOrigin?: string };

export function createApprovalService(
  store: ApprovalStore,
  questions?: ApprovalQuestions,
  frontend?: (
    ownerUserId: string,
    botId: string,
    snapshot: ApprovalContinuation,
  ) => Promise<unknown>,
  options: SuiteOrigins & {
    /** The deployment's configured model, for auto-review and pre-approval checks. */
    review?: ReviewModel;
    gristOrganizationsOf?: GristOrganizationsOf;
    /** Escouade (#1845) : ce que l'écran lit d'une action faite avant que le fil le porte. */
    resultatsDuFil?: ResultatsDuFil;
    /** Escouade (#1848) : combien de fois la personne a écrit dans le fil depuis cet appel. */
    parolesDepuis?: ParolesDepuis;
  } = {},
) {
  // #663 : seul le refus effectivement inscrit fait foi. Les écritures de clôture
  // sont idempotentes. Si le serveur tombe, le passage suivant retrouve le refus
  // et termine uniquement ces écritures. Une demande completed ne doit plus rien.
  async function finishRefusal(
    request: ApprovalRecord,
    reason: string,
    dependencies: Pick<ApprovalResumeDependencies, "closeRefusal">,
  ) {
    // Escouade (#1845) : tant qu'une autre carte du même message attend, ce qui attendait le tour
    // l'attend encore. La dernière le clôt.
    const { ownerUserId, id } = request;
    if ((await store.tour?.suite(ownerUserId, id))?.suite === "attend") return;
    await dependencies.closeRefusal?.(id, reason);
    await store.finish(ownerUserId, id);
  }

  /**
   * Escouade (#1845) : ce que la reprise donne au tour, ou rien quand une autre carte du même message
   * attend encore : la demande est alors close avec son résultat, et la dernière répondue relancera
   * le tour, une fois, avec tous. Voir ./un-seul-tour.ts.
   */
  async function suiteUnique(
    request: ApprovalRecord,
    continuation: ApprovalContinuation,
    result: ApprovalResult,
    dependencies: Pick<ApprovalResumeDependencies, "runEnCours">,
  ) {
    // Rendue sans essai compté, comme pour toute conversation occupée. L'action n'est pas refaite.
    if (dependencies.runEnCours?.(continuation))
      throw new ThreadBusyError(continuation.threadId);
    const tour = await store.tour?.suite(request.ownerUserId, request.id);
    if (tour?.suite === "attend") return undefined;
    const suite = await continuationForThread(request, continuation, result);
    const voisines: ResultatVoisin[] = [];
    for (const voisine of tour?.voisines ?? []) {
      const sienne = voisine.action.continuation;
      // Le partage privé d'un relais répond à l'appel du relais, que porte déjà l'accord du relais.
      if (!sienne || voisine.action.actionRetenue) continue;
      // Encore en attente : la personne ne peut plus y répondre, et elle n'a pas retenu le tour.
      const lue: ApprovalResult =
        voisine.status === "pending"
          ? { content: CARD_UNAVAILABLE }
          : (
              await continuationForThread(
                voisine,
                sienne,
                await issueDe(voisine),
              )
            ).result;
      voisines.push({
        approvalId: voisine.id,
        toolCallId: sienne.toolCallId,
        // Son appel peut manquer à la suite, qui le reprend d'ici : masqué comme il l'y serait.
        messages: historiqueGrist().messages(sienne.messages),
        content: lue.content,
        ...(lue.error !== undefined ? { error: lue.error } : {}),
      });
    }
    if (!voisines.length) return suite;
    return {
      ...suite,
      continuation: {
        ...suite.continuation,
        messages: avecLesVoisines(
          suite.continuation.messages,
          continuation.toolCallId,
          voisines,
        ),
      },
      reunie: true,
    };
  }

  /** Escouade (#1845) : ce qu'est devenue une action dont plus aucune reprise ne s'occupe. */
  async function issueDe(demande: ApprovalRecord): Promise<ApprovalResult> {
    if (demande.result)
      return demande.result.error
        ? ((await issueDuPartageRetenu(demande)) ?? demande.result)
        : demande.result;
    if (demande.status === "denied")
      return { content: DECLINED_BY_PERSON, error: DECLINED_BY_PERSON };
    if (demande.decision === "handled") return { content: HANDLED_BY_PERSON };
    return { content: OUTCOME_UNKNOWN, error: OUTCOME_UNKNOWN };
  }

  // La reprise peut retrouver un reçu déjà enregistré avant une interruption.
  // Laisser ce reçu intact, sans le transmettre au fil après un retrait.
  async function continuationForThread(
    request: ApprovalRecord,
    continuation: ApprovalContinuation,
    result: ApprovalResult,
  ) {
    const canRead = gristAccess(
      request.ownerUserId,
      options.gristOrganizationsOf,
    );
    const allowed = await canRead(request.action, request.status);
    // La reprise conserve les arguments de l'appel autorisé, mais ne rend
    // pas au modèle une autre écriture présente dans son instantané.
    const current =
      allowed &&
      estEcritureGrist(continuation.toolName, request.action.toolRef) &&
      continuation.toolCallId === request.action.toolCallId &&
      continuation.threadId === request.action.threadId &&
      continuation.runId === request.action.runId
        ? continuation.toolCallId
        : undefined;
    const filtre = historiqueGrist([], current);
    return {
      continuation: {
        ...continuation,
        ...(!allowed ? { args: {} } : {}),
        messages: filtre.messages(continuation.messages),
        state: filtre.instantane(continuation.state),
      },
      result: allowed
        ? parseApprovalResult(result)
        : {
            content: GRIST_RECEIPT_UNAVAILABLE,
            error: GRIST_RECEIPT_UNAVAILABLE,
          },
    };
  }

  function ecritureDuPoste(candidate: ApprovalCandidate): ApprovalCandidate {
    return {
      ...candidate,
      toolRef: "computer_write_file",
      effect: "write",
      scope: "workspace",
      account: undefined,
    };
  }

  /**
   * A personal "allow" rule closes the requests it now covers that were only waiting on the person's
   * default or their own rules. Safety hand-offs, team rules and auto-review stops are left alone.
   */
  async function withdrawAllowed(ownerUserId: string, rule: ApprovalRule) {
    if (rule.behaviour !== "allow" || !store.policy) return;
    await store.policy.withdrawPending(
      ownerUserId,
      WITHDRAWN_RULE_ALLOWS,
      (action) =>
        !action.policy?.closed &&
        (!action.demandeDuPoste ||
          ruleMatches(rule, ecritureDuPoste(action))) &&
        (!action.policy ||
          action.policy.source === "default" ||
          action.policy.source === "personal_rule") &&
        ruleMatches(rule, action),
    );
  }
  /**
   * Escouade (#409) : l'accord qu'une demande a retenu (`actionRetenue`), tel que sa reprise peut le
   * porter, ou rien. Le partage privé d'un relais est demandé à l'exécution de l'accord du relais,
   * qui s'arrête là sans rien envoyer ; la reprise du partage fait partir ce même relais. L'accord ne
   * vaut que s'il est celui que la demande nomme, à la même empreinte, pour le même appel de la même
   * conversation (même run, même appel), et s'il a été exécuté sans aboutir : consommé, avec une
   * erreur pour réponse. La porte ne le reconnaît ensuite qu'à cette empreinte, celle de l'action
   * qu'il a vue, recalculée sur l'appel repris.
   */
  async function accordRetenu(
    owner: string,
    action: ApprovalAction,
    continuation: ApprovalContinuation,
  ): Promise<{ approvalId: string; digest: string } | undefined> {
    const retenue = action.actionRetenue;
    if (!retenue) return undefined;
    let accord: ApprovalRecord;
    try {
      accord = await store.get(owner, retenue.approvalId);
    } catch (error) {
      if (error instanceof ApprovalNotFoundError) return undefined;
      throw error;
    }
    return accord.action.actionDigest === retenue.actionDigest &&
      accord.action.runId === action.runId &&
      accord.action.toolCallId === continuation.toolCallId &&
      accord.consumedAt !== null &&
      accord.result?.error !== undefined
      ? { approvalId: accord.id, digest: accord.action.actionDigest }
      : undefined;
  }
  /**
   * Escouade (#432) : CE QU'EST DEVENU LE PARTAGE QU'UN ACCORD A RETENU, pour le rejeu de cet accord.
   * Exécuté, l'accord d'un relais (#409) garde pour réponse l'attente du partage privé (« Waiting for
   * permission… »), et la décision du propriétaire arrive ensuite sur la demande du partage. Rejoué
   * tel quel, le relais disait encore attendre, après le refus du partage comme après son départ. La
   * réponse du rejeu est donc celle du partage, quand il en a une : sa réponse enregistrée, ou son
   * refus pas encore repris. En attente, ou autorisé et pas encore repris, l'attente reste vraie.
   *
   * Le partage est retrouvé comme sa reprise retrouve l'accord (`accordRetenu`), à l'envers : il
   * nomme cet accord, à son empreinte, pour le même run et le même appel. Lecture seule : l'accord
   * garde sa réponse. Au-delà des demandes que rend `list`, le rejeu garde l'attente, et rien ne part.
   */
  async function issueDuPartageRetenu(
    accord: ApprovalRecord,
  ): Promise<{ content: string; error?: string } | undefined> {
    const partage = (await store.list(accord.ownerUserId)).find(
      (record) =>
        record.action.toolRef === PRIVATE_SHARE_TOOL_REF &&
        record.action.actionRetenue?.approvalId === accord.id &&
        record.action.actionRetenue.actionDigest ===
          accord.action.actionDigest &&
        record.action.runId === accord.action.runId &&
        record.action.continuation?.toolCallId === accord.action.toolCallId,
    );
    if (!partage) return undefined;
    if (partage.result) return partage.result;
    if (partage.status === "denied")
      return { content: DECLINED_BY_PERSON, error: DECLINED_BY_PERSON };
    return undefined;
  }
  /** Safety, rules, auto-review and the person's default, settled once per action and audited. */
  async function evaluate(
    candidate: ApprovalCandidate,
    localOnly = false,
  ): Promise<ApprovalPolicyOutcome | undefined> {
    const policy = store.policy;
    if (!policy) return undefined;
    const [preferences, team, teamRules, personal, guidance] =
      await Promise.all([
        policy.preferences(candidate.actorId),
        policy.teamSettings(),
        policy.teamRules(),
        store.rules(candidate.actorId),
        // The admin's guidance for auto-review, which the reviewer reads below the built-in rules.
        localOnly ? null : (policy.reviewerGuidance?.() ?? null),
      ]);
    const continuation = candidate.continuation ?? currentApprovalContext();
    // Only this conversation's answers: one given in another conversation never reaches this one.
    const conversation =
      continuation?.threadId && policy.conversationGrants
        ? await policy.conversationGrants(
            candidate.actorId,
            continuation.threadId,
          )
        : [];
    const outcome = await decideAction({
      candidate,
      messages: continuation?.messages,
      ...(continuation?.initiator ? { initiator: continuation.initiator } : {}),
      team: teamRules,
      personal,
      conversation,
      actionKinds: team.actionKinds,
      customRulesEnabled: team.customRulesEnabled,
      autoReview: preferences.autoReview || team.enforceAutoReview,
      askBeforeChanges: preferences.enabled,
      ...(!localOnly && options.review ? { model: options.review } : {}),
      ...(guidance ? { guidance } : {}),
    });
    // Une vérification locale n'est ni une nouvelle action ni une revue par le modèle.
    if (localOnly) return outcome;
    // An unremarkable read is not a verdict anybody asked for; everything else is on the trail.
    if (
      outcome.review ||
      outcome.behaviour !== "allow" ||
      outcome.source !== "default"
    )
      await policy.recordDecision({
        ownerUserId: candidate.actorId,
        botId: candidate.botId,
        toolRef: candidate.toolRef,
        effect: candidate.effect,
        scope: candidate.scope,
        /*
         * Escouade (#586, #620) : sans aucune phrase libre quand le relecteur a lu l'action, ou
         * qu'elle confie un texte privé à autrui. Seul un relais vers la même personne la garde.
         */
        outcome: outcomePourLeRegistre(outcome, candidate),
        // Escouade (#587) : la marque de la raison gardée, que le lecteur du registre distingue.
        ...(candidate.ownerOnly ? { ownerOnly: true as const } : {}),
        target: candidate.target,
        ...(continuation?.initiator
          ? { initiator: continuation.initiator }
          : {}),
        ...callOf(continuation),
      });
    return outcome;
  }
  return {
    store,
    /**
     * The reviewer model the gate asks, so a replay of auto-review over past requests asks the very
     * same one (./reviewer-guidance.ts). Absent where none is configured, and then the gate fails closed.
     */
    reviewer: options.review,
    /**
     * #1093. Une lecture nécessaire pour préparer une carte ne doit ni
     * consommer son accord ni ouvrir une deuxième carte avec le même appel.
     * Une tâche exige un accord pour toute lecture sur le compte de service.
     */
    async mayReadForApproval(candidate: ApprovalCandidate): Promise<boolean> {
      const thread = candidate.continuation?.threadId;
      if (candidate.effect !== "read" || !thread || !store.policy) return false;
      if (await store.asksEveryChange?.(candidate.actorId, thread))
        return false;
      return (await evaluate(candidate))?.behaviour === "allow";
    },
    /** #1193. Une copie ne peut ouvrir de carte ni déclencher une revue par modèle. */
    async mayReuseRead(candidate: ApprovalCandidate): Promise<boolean> {
      if (
        candidate.effect !== "read" ||
        candidate.writesToComputer ||
        !store.policy
      )
        return false;
      const thread = candidate.continuation?.threadId;
      if (
        thread &&
        !candidate.ownConnectionRead &&
        (await store.asksEveryChange?.(candidate.actorId, thread))
      )
        return false;
      return (await evaluate(candidate, true))?.behaviour === "allow";
    },
    async frontendAction(
      ownerUserId: string,
      botId: string,
      input: unknown,
      /**
       * Escouade (#155) : le run que le navigateur a envoyé, quand il le nomme à part (en-tête
       * `RUN_HEADER`). Le `runId` de la continuation est celui de l'événement `RUN_STARTED`, qu'un
       * collègue distant peut choisir lui-même ; la porte, elle, a gardé la chaîne sous celui du corps.
       */
      runNomme?: string,
    ) {
      if (!frontend)
        throw new ApprovalRefusedError(
          personError("approval.computer_unavailable"),
        );
      const snapshot = parseApprovalContinuation(input);
      snapshot.initiator = PERSON_INITIATOR;
      // Escouade (#83) : une chaîne écrite par le navigateur n'est jamais lue.
      snapshot.forwardedProps = sansChaine(snapshot.forwardedProps);
      /*
       * Escouade (#155) : celle que la porte a posée sur le run que le navigateur nomme, lue côté
       * serveur pour cette personne et cette conversation. La demande de validation, l'action et sa
       * reprise la portent ainsi (`approvalAction` la lit dans ces `forwardedProps`).
       */
      const chaine = await chaineDuRun({
        personneId: ownerUserId,
        threadId: snapshot.threadId,
        runId: runNomme ?? snapshot.runId,
        agentId: botId,
      });
      if (chaine)
        snapshot.forwardedProps = propsAvecChaine(
          snapshot.forwardedProps,
          chaine,
        );
      if (!snapshot.toolName.startsWith("computer_"))
        throw new ApprovalRefusedError(
          personError("approval.tool_not_in_request"),
        );
      const call = snapshot.messages
        .flatMap((message) =>
          message.role === "assistant" ? (message.toolCalls ?? []) : [],
        )
        .find((call) => call.id === snapshot.toolCallId);
      if (
        !call ||
        call.function.name !== snapshot.toolName ||
        !isDeepStrictEqual(
          JSON.parse(call.function.arguments),
          snapshot.args,
        ) ||
        snapshot.messages.some(
          (message) =>
            message.role === "tool" && message.toolCallId === call.id,
        )
      )
        throw new ApprovalRefusedError(
          personError("approval.call_not_waiting"),
        );
      return withApprovalContext(snapshot, () =>
        frontend(ownerUserId, botId, snapshot),
      );
    },
    async validateReentry(
      action: ApprovalAction,
      execute: () => Promise<unknown>,
    ): Promise<ApprovalAction> {
      const continuation = parseApprovalContinuation(action.continuation);
      const probe: { action?: ApprovalAction } = {};
      try {
        await withApprovalContext(continuation, () =>
          validationProbe.run(probe, execute),
        );
      } catch (error) {
        if (!(error instanceof ApprovalValidated)) throw error;
      }
      if (!probe.action)
        throw new ApprovalRefusedError(
          personError("approval.no_longer_available"),
        );
      return probe.action;
    },
    async gate(
      candidate: ApprovalCandidate,
    ): Promise<ApprovalPermit | undefined> {
      const probe = validationProbe.getStore();
      if (probe) {
        probe.action = approvalAction(candidate);
        throw new ApprovalValidated();
      }
      // The approved action itself, being executed by `resume`. Decided already; never re-asked.
      const authority = executionAuthority.getStore();
      if (authority) {
        const approved = approvalAction(candidate);
        if (
          authority.owner === approved.actorId &&
          (authority.digest === approved.actionDigest ||
            // Escouade (#409) : l'accord retenu, pour l'action même qu'il a vue, à son empreinte.
            authority.retenue?.digest === approved.actionDigest)
        )
          return;
      }
      /*
       * The person's own earlier answer in this conversation comes first, before any policy that
       * might now allow the action: a declined action and its equivalents are not tried again until
       * the person has spoken since, and an action already waiting is not asked about twice.
       */
      const policy = store.policy;
      const continuation = candidate.continuation ?? currentApprovalContext();
      /*
       * A TASK STARTED FROM A CHECK-IN ASKS BEFORE EVERYTHING BUT A TRUSTED READ, whatever the
       * person's own switch or rules would allow: the work came from something a Bot noticed, not
       * something the person wrote out, so they see each step before it happens. The one thing it
       * does unasked is read an app the person connected with their own account, with a tool a
       * reviewed read list names (`ownConnectionRead`). A tool only labelled a read, by its server or
       * a broker, asks; so does a read chat would run freely (a page, a search on the deployment's
       * key). A stricter answer (a hand-off, a refusal) still stands.
       */
      const inTask =
        continuation?.threadId !== undefined &&
        (await store.asksEveryChange?.(
          candidate.actorId,
          continuation.threadId,
        )) === true;
      const trustedRead = inTask && candidate.ownConnectionRead === true;
      const taskAsks = inTask && !trustedRead;
      const equivalence =
        policy &&
        (candidate.effect !== "read" || taskAsks) &&
        continuation?.threadId
          ? equivalenceOf(candidate)
          : undefined;
      const userTurns = userTurnsOf(continuation);
      let replacesGristRequestId: string | undefined;
      if (policy && equivalence && continuation) {
        const prior = await policy.findEquivalent({
          ownerUserId: candidate.actorId,
          threadId: continuation.threadId,
          equivalence,
          excludeToolCallId: continuation.toolCallId,
        });
        if (prior?.status === "pending") {
          // #1095 : seule une proposition vérifiée dans l'autre mode
          // peut remplacer une attente devenue invisible.
          if (!gristModeChanged(prior.action, candidate))
            throw new ApprovalRefusedError(ALREADY_WAITING);
          replacesGristRequestId = prior.id;
        }
        /*
         * Escouade (#1845) : la même action, autorisée et pas encore faite. Elle ouvrait une seconde
         * carte, qui ne disait pas « déjà parti », ou passait sans carte sur « Pour cette
         * conversation » : le même envoi partait deux fois.
         */
        if (prior && (await store.tour?.enCours(prior)))
          throw new ApprovalRefusedError(
            prior.decision === "handled"
              ? HANDLED_BY_PERSON
              : APPROVED_IN_PROGRESS,
          );
        if (
          prior?.decision === "deny" &&
          (prior.action.userTurns ?? 0) >= userTurns
        ) {
          await policy.recordDecision({
            ownerUserId: candidate.actorId,
            botId: candidate.botId,
            toolRef: candidate.toolRef,
            effect: candidate.effect,
            scope: candidate.scope,
            outcome: {
              behaviour: "deny",
              source: "person_declined",
              reason: DECLINED_BY_PERSON,
            },
            target: candidate.target,
            ...(continuation.initiator
              ? { initiator: continuation.initiator }
              : {}),
            ...callOf(continuation),
          });
          throw new ApprovalRefusedError(DECLINED_BY_PERSON);
        }
      }
      /*
       * A trusted read in a task is judged as the read it is, the way a check-in judges it: the
       * person's and the team's rules about reads still apply, and the switch that asks before
       * changes does not, though chat classifies the tool as a change.
       */
      let evaluated = await evaluate(
        trustedRead ? { ...candidate, effect: "read" } : candidate,
      );
      let demandeDuPoste = false;
      if (candidate.writesToComputer) {
        // La carte et la reprise gardent les identifiants de la source, jamais ses octets.
        const poste = await evaluate(ecritureDuPoste(candidate));
        if (poste && poste.behaviour !== "allow") {
          demandeDuPoste = true;
          const priorite = { allow: 0, ask: 1, hand_off: 2, deny: 3 } as const;
          const memeReglage =
            evaluated?.source === "default" && poste.source === "default";
          // À rang égal, conserver la règle explicite du connecteur quand le poste
          // demande seulement à cause du réglage général. Désactiver celui-ci doit laisser la règle en place.
          if (
            !evaluated ||
            priorite[poste.behaviour] > priorite[evaluated.behaviour] ||
            (priorite[poste.behaviour] === priorite[evaluated.behaviour] &&
              (evaluated.source === "default" ||
                (poste.closed && !evaluated.closed)))
          )
            evaluated = poste;
          if (!memeReglage) evaluated = { ...evaluated, closed: true };
        }
      }
      /*
       * EVERY ASK IN A TASK IS THE TASK'S, whichever layer would have asked anyway. An ask the
       * person's own switch or rule raised would otherwise keep `default` or `personal_rule`, and
       * those are exactly what "Always allow here", turning the switch off and saving an allow rule
       * answer: the card would offer a rule the next task ignores, and the switch or the rule would
       * withdraw what the task is waiting on. Only a stricter answer, a hand-off or a refusal,
       * keeps its own source.
       *
       * Escouade (#171) : une carte fermée le reste dans une tâche. La validation d'une tâche peut se
       * répondre depuis Slack ou Teams, dès que la personne a lié la conversation de la tâche, une
       * conversation ordinaire. Or une carte fermée ne s'y autorise que si elle montre toute l'action
       * (`decideFromCard` dans delivery/opentag-agent.ts). Sans ce drapeau, la carte d'une tâche
       * passait ce contrôle. Preuve : tasks.integration.test.ts, « la validation d'une tâche ».
       */
      const outcome: ApprovalPolicyOutcome | undefined =
        taskAsks &&
        evaluated?.behaviour !== "hand_off" &&
        evaluated?.behaviour !== "deny"
          ? {
              behaviour: "ask",
              source: "task",
              reason: TASK_ASKS,
              reasonId: "task_asks",
              ...(evaluated?.review ? { review: evaluated.review } : {}),
              ...(evaluated?.closed ? { closed: true } : {}),
            }
          : evaluated;
      // #1286. Après un changement de règle, ce même appel de brouillon
      // reste soumis à sa décision et à son résultat. Un nouvel appel
      // conserve la politique courante.
      const {
        ownConnectionRead: _trust,
        existingMailDraft,
        ...asked
      } = candidate;
      if (
        !(existingMailDraft && candidate.toolRef === "messagerie/create_draft")
      ) {
        if (outcome) {
          if (outcome.behaviour === "allow") return;
        } else if (
          candidate.effect === "read" ||
          trustedRead ||
          !(await store.enabled(candidate.actorId))
        )
          return;
      }
      const action: ApprovalAction = {
        ...approvalAction(asked),
        ...(demandeDuPoste ? { demandeDuPoste: true } : {}),
        ...(outcome ? { policy: outcome } : {}),
        ...(equivalence ? { equivalence, userTurns } : {}),
      };
      const retrait = retraitDeConsultation(action);
      const request = await store
        .open(action, replacesGristRequestId, retrait)
        .catch((error: unknown) => {
          // Escouade (#909, onzième lot) : une carte Grist que le registre n'a pas laissé remplacer.
          // L'outil dit au collègue IA que rien n'a été fait ; la raison part au journal ici.
          if (error instanceof TraceRefuseeError) journaliserLeRefus(error);
          throw error;
        });
      // Une consultation ne reçoit jamais d'accord. Même retirée dès l'insertion,
      // la demande doit arrêter le spécialiste et rendre la main au demandeur (#1180).
      if (retrait)
        throw new HeadlessToolSuspension("This action requires approval.", {
          kind: "approval",
          approvalId: request.id,
          requestId: request.id,
          continuation: action.continuation,
        });
      if (request.decision === "handled")
        return { replay: HANDLED_BY_PERSON, complete: async () => undefined };
      if (request.result) {
        // Escouade (#432) : un accord exécuté sans aboutir répond, au rejeu, ce qu'est devenu le
        // partage qu'il a retenu, s'il y en a un.
        const result = request.result.error
          ? ((await issueDuPartageRetenu(request)) ?? request.result)
          : request.result;
        if (result.error) throw new ApprovalAlreadyAnsweredError(result.error);
        let replay: unknown;
        try {
          replay = JSON.parse(result.content);
        } catch {
          replay = result.content;
        }
        if (action.toolRef === GRIST_ADD) {
          // #1181 : seul le reçu confirmé de cette carte fait foi. La reprise
          // enregistre l'enveloppe de vendorAnswer, sans les organisations de
          // l'objet d'un appel direct. Rétablir celle de la carte d'origine.
          const scope = request.action.gristAddScope;
          if (!scope || reviewedAddition(request).gristAdd !== "confirmed")
            throw new ApprovalAlreadyAnsweredError(GRIST_RECEIPT_UNAVAILABLE);
          if (typeof replay === "string") {
            if (!isMarkedUntrusted(replay, "connector result"))
              throw new ApprovalAlreadyAnsweredError(GRIST_RECEIPT_UNAVAILABLE);
            replay = {
              text: replay,
              isError: false,
              ...(scope.mode === "services"
                ? { gristOrganizations: [scope.organizationId] }
                : {}),
            };
          }
        }
        return { replay, complete: async () => undefined };
      }
      if (request.status === "denied")
        throw new ApprovalAlreadyAnsweredError(DECLINED_BY_PERSON);
      if (
        request.status === "approved" &&
        (await store.consume(action.actorId, request.id, action.actionDigest))
      )
        return {
          complete: async (output) => {
            // Le magasin transmet une exception interne, jamais le texte
            // ou la forme JSON d'une réponse du fournisseur.
            const mail = mailOf(output);
            const failure =
              (action.toolRef === GRIST_UPDATE ||
                action.toolRef === GRIST_ADD ||
                action.toolRef === "messagerie/create_draft" ||
                (action.toolRef === "messagerie/send_mail" &&
                  mail?.outcome === "not_sent")) &&
              output instanceof ApprovalRefusedError
                ? output
                : undefined;
            const content =
              failure?.message ??
              (typeof output === "string" ? output : JSON.stringify(output));
            if (content === undefined)
              throw new ApprovalRefusedError(personError("approval.no_result"));
            await store.saveResult(action.actorId, request.id, {
              content,
              ...(failure ? { error: content } : {}),
              ...draftResult(action, output),
              ...(mail ? { mail } : {}),
              ...eventResult(request, output),
              ...additionResult(action, output),
              ...updateResult(
                action,
                failure?.gristWrite ??
                  (isConfirmedUpdate(output) ? "confirmed" : "uncertain"),
              ),
            });
            await store.finish(action.actorId, request.id);
          },
        };
      if (request.status !== "pending")
        throw new ApprovalAlreadyAnsweredError(
          "This approval has already been used or revoked. The action was not repeated.",
        );
      const handOff = request.action.policy?.behaviour === "hand_off";
      throw new HeadlessToolSuspension(
        handOff
          ? `This needs you: ${request.action.policy?.reason} Do it yourself, then mark it done on the Bot's page in ${productName()}.`
          : "This action is waiting for your approval.",
        {
          kind: "approval",
          approvalId: request.id,
          requestId: request.id,
          ...(handOff ? { handoff: true } : {}),
          continuation: action.continuation,
        },
      );
    },
    async decide(ownerUserId: string, id: string, decision: ApprovalDecision) {
      if (!(APPROVAL_DECISIONS as readonly string[]).includes(decision))
        throw new ApprovalRefusedError(
          "Choose allow once, allow for this conversation, always allow, deny, or done.",
        );
      // Un onglet ouvert peut encore porter une carte que la boîte ne
      // remet plus. Relire le périmètre avant la transaction de décision.
      const { action, status } = await store.get(ownerUserId, id);
      // #1286. Une ancienne carte ne montrait aucun expéditeur. Elle reste refusable.
      if (
        usesMailSender(action.toolRef) &&
        !action.mailSender &&
        decision !== "deny" &&
        decision !== "handled"
      )
        throw new ApprovalRefusedError(
          personError("approval.no_longer_available"),
        );
      if (options.gristOrganizationsOf || action.toolRef === GRIST_ADD) {
        const canRead = gristAccess(ownerUserId, options.gristOrganizationsOf);
        if (!(await canRead(action, status)))
          throw new ApprovalRefusedError(
            personError("approval.no_longer_available"),
          );
      }
      /*
       * Escouade (#1848) : une action refusée n'est plus retentée tant que la personne n'a pas reparlé.
       * Ce qu'elle a écrit avant de refuser ne compte pas. Un fil illisible n'empêche pas de refuser.
       */
      const paroles =
        decision === "deny" && options.parolesDepuis
          ? await options.parolesDepuis(ownerUserId, action).catch((erreur) => {
              console.warn(
                JSON.stringify({
                  type: "approval-thread-unread",
                  approvalId: id,
                  error: erreur instanceof Error ? erreur.name : "unknown",
                }),
              );
              return 0;
            })
          : 0;
      return store.decide(ownerUserId, id, decision, paroles);
    },
    revoke: (ownerUserId: string, id: string) => store.revoke(ownerUserId, id),
    /** Turn off one "Allow for this conversation": the next such call in it asks again. */
    async revokeConversationGrant(ownerUserId: string, id: string) {
      if (!store.policy?.revokeConversationGrant)
        throw new ApprovalRefusedError(
          personError("approval.conversation_grants_unavailable"),
        );
      return store.policy.revokeConversationGrant(ownerUserId, id);
    },
    async answerQuestion(
      ownerUserId: string,
      id: string,
      response: string,
      options?: { inConversation?: boolean; queueMessageId?: string },
    ) {
      if (!questions)
        throw new ApprovalRefusedError(
          personError("approval.questions_unavailable"),
        );
      return questions.respond(ownerUserId, id, response, options);
    },
    async dismissQuestion(ownerUserId: string, id: string) {
      if (!questions)
        throw new ApprovalRefusedError(
          personError("approval.questions_unavailable"),
        );
      return questions.dismiss(ownerUserId, id);
    },
    /**
     * #1151 : ce que la carte d'un courriel demande de vérifier dans Docs, avec le compte de la
     * personne : les documents de l'instance que le corps cite, et ses destinataires. Seulement sur
     * sa propre carte, en attente, ou de son brouillon enregistré ; null sinon. Rien n'est lu ici
     * chez Docs : la route le fait (`docsAccessRoutes`).
     */
    async docsAVerifier(ownerUserId: string, id: string) {
      const request = await store.get(ownerUserId, id);
      const { action } = request;
      if (
        request.ownerUserId !== ownerUserId ||
        action.actorId !== ownerUserId ||
        !(request.status === "pending" || savedMailDraft(request, ownerUserId))
      )
        return null;
      const documentIds = documentsCites(action, options.docsOrigin);
      if (!documentIds.length) return null;
      /*
       * Une réponse Outlook ne part qu'à l'expéditeur du message d'origine : `createReply` ne lit
       * ni `to` ni `cc`, et les arguments ne nomment pas cet expéditeur. Rien à comparer : la carte
       * dit que les destinataires n'ont pas été vérifiés.
       */
      const reponse = estUneReponse(action.args);
      const adresses = reponse ? [] : destinatairesDe(action.args);
      if (!reponse && !adresses.length) return null;
      return {
        documentIds: documentIds.slice(0, MAX_DOCUMENTS_VERIFIES),
        adresses: adresses.slice(0, MAX_DESTINATAIRES_VERIFIES),
        // Ce qui n'a pas été lu reste à vérifier à la main : la carte le dit.
        incomplet:
          reponse ||
          documentIds.length > MAX_DOCUMENTS_VERIFIES ||
          adresses.length > MAX_DESTINATAIRES_VERIFIES,
      };
    },
    async inbox(ownerUserId: string) {
      const requests = await store.list(ownerUserId);
      // #1175 : seule une mention neutre est possible, sans rattachement
      // à un fil. Ne jamais signaler un retrait par l'exploitant (#1167),
      // une carte d'un autre service, ou une identité incohérente.
      const gristHistoryUnavailableCount = requests.filter(
        ({ ownerUserId: owner, status, action }) =>
          (status === "completed" || status === "denied") &&
          (action.toolRef === GRIST_UPDATE ||
            (action.toolRef === GRIST_ADD &&
              !Object.hasOwn(action, "gristAddScope"))) &&
          owner === ownerUserId &&
          action.actorId === ownerUserId &&
          !Object.hasOwn(action, "gristClosedByOperator") &&
          !Object.hasOwn(action, "gristInstance") &&
          !Object.hasOwn(action, "gristOrganizationId"),
      ).length;
      const canRead = gristAccess(ownerUserId, options.gristOrganizationsOf);
      const policy = store.policy;
      const [preferences, team, teamRules] = policy
        ? await Promise.all([
            policy.preferences(ownerUserId),
            policy.teamSettings(),
            policy.teamRules(),
          ])
        : [undefined, undefined, []];
      return {
        enabled: await store.enabled(ownerUserId),
        ...(gristHistoryUnavailableCount
          ? { gristHistoryUnavailableCount }
          : {}),
        /*
         * Escouade (#511, point 3) : la carte d'un partage privé en attente avertit dès qu'un même
         * contenu a peut-être déjà été envoyé dans sa conversation, même ouverte avant, sur les
         * demandes que cette page lit déjà. Escouade (#524, point 4) : et, pour une demande de
         * partage en attente qu'elles n'avertissent pas, sur celles du même contenu que le magasin
         * retrouve au-delà (`servedLike`). Escouade (#1492) : de même, la carte d'un envoi de la
         * messagerie dont un même courriel est parti, ou peut-être parti, dans sa conversation
         * (`avecEnvoiIdentique`, ./envoi-identique.ts).
         */
        requests: (
          await Promise.all(
            requests.map(async (request) => {
              if (!(await canRead(request.action, request.status))) return null;
              return publicApproval(
                await avecEnvoiIdentique(
                  store,
                  ownerUserId,
                  await withUsedBeforeWarning(
                    store,
                    ownerUserId,
                    request,
                    requests,
                  ),
                  requests,
                ),
                options,
                ownerUserId,
              );
            }),
          )
        ).filter((request) => request !== null),
        rules: await store.rules(ownerUserId),
        teamRules,
        conversationGrants: (
          (await policy?.allConversationGrants?.(ownerUserId)) ?? []
        ).map(publicGrant),
        ...(preferences && team
          ? {
              preferences,
              team,
              hostCommands: effectiveHostCommandPolicy(
                preferences.hostCommands,
                team.hostCommandsCap,
              ),
            }
          : {}),
        questions: (await questions?.list(ownerUserId)) ?? [],
      };
    },
    /** Escouade (#1845) : le résultat de ces appels, tel que le fil le recevra (./etat-des-appels.ts). */
    results: (
      ownerUserId: string,
      threadId: string,
      toolCallIds: readonly string[],
    ) =>
      options.resultatsDuFil?.({ ownerUserId, threadId }, toolCallIds) ??
      Promise.resolve({}),
    /** Commands on this person's own computer, after the team cap: the stricter setting applies. */
    async hostCommandPolicy(ownerUserId: string): Promise<HostCommandPolicy> {
      const policy = store.policy;
      if (!policy) return "ask";
      const [preferences, team] = await Promise.all([
        policy.preferences(ownerUserId),
        policy.teamSettings(),
      ]);
      return effectiveHostCommandPolicy(
        preferences.hostCommands,
        team.hostCommandsCap,
      );
    },
    async setPreferences(
      ownerUserId: string,
      input: Partial<ApprovalPreferences>,
    ) {
      if (!store.policy)
        throw new ApprovalRefusedError(
          personError("approval.custom_rules_unavailable"),
        );
      /*
       * Escouade (#909, dixième lot) : l'interrupteur s'écrit avec les autres réglages, et sa ligne,
       * dans la transaction de `setPreferences`. Écrit à part juste avant, il restait coupé quand le
       * registre refusait le reste.
       */
      const saved = await store.policy.setPreferences(ownerUserId, input);
      // Requests that were only asked because of this switch would otherwise wait for ever.
      if (input.enabled === false)
        await store.policy.withdrawPending(
          ownerUserId,
          WITHDRAWN_APPROVALS_OFF,
          (action) => !action.policy || action.policy.source === "default",
        );
      return saved;
    },
    async createRule(ownerUserId: string, input: ApprovalRuleInput) {
      const policy = store.policy;
      if (!policy)
        throw new ApprovalRefusedError(
          personError("approval.custom_rules_unavailable"),
        );
      if (!(await policy.teamSettings()).customRulesEnabled)
        throw new ApprovalRefusedError(
          personError("approval.custom_rules_off"),
        );
      const rule = await policy.createRule(ownerUserId, input);
      await withdrawAllowed(ownerUserId, rule);
      return rule;
    },
    async updateRule(
      ownerUserId: string,
      id: string,
      input: Partial<ApprovalRuleInput>,
    ) {
      const policy = store.policy;
      if (!policy)
        throw new ApprovalRefusedError(
          personError("approval.custom_rules_unavailable"),
        );
      if (!(await policy.teamSettings()).customRulesEnabled)
        throw new ApprovalRefusedError(
          personError("approval.custom_rules_off"),
        );
      const rule = await policy.updateRule(ownerUserId, id, input);
      await withdrawAllowed(ownerUserId, rule);
      return rule;
    },
    async updateTeamRule(
      by: string,
      id: string,
      input: Partial<ApprovalRuleInput>,
    ) {
      if (!store.policy)
        throw new ApprovalRefusedError(
          personError("approval.team_rules_unavailable"),
        );
      return store.policy.updateTeamRule(by, id, input);
    },
    async setTeamSettings(by: string, input: Partial<ApprovalTeamSettings>) {
      if (!store.policy)
        throw new ApprovalRefusedError(
          personError("approval.team_rules_unavailable"),
        );
      return store.policy.setTeamSettings(by, input);
    },
    async createTeamRule(by: string, input: ApprovalRuleInput) {
      if (!store.policy)
        throw new ApprovalRefusedError(
          personError("approval.team_rules_unavailable"),
        );
      return store.policy.createTeamRule(by, input);
    },
    async revokeTeamRule(by: string, id: string) {
      if (!store.policy)
        throw new ApprovalRefusedError(
          personError("approval.team_rules_unavailable"),
        );
      return store.policy.revokeTeamRule(by, id);
    },
    /** Several team rules in one save, with the sentence they were written from. */
    async createTeamRules(
      by: string,
      input: readonly ApprovalRuleInput[],
      authoring?: ApprovalRuleAuthoring,
    ) {
      if (!store.policy?.createTeamRules)
        throw new ApprovalRefusedError(
          personError("approval.team_rules_unavailable"),
        );
      return store.policy.createTeamRules(by, input, authoring);
    },
    async resume(
      ownerUserId: string,
      id: string,
      dependencies: ApprovalResumeDependencies,
    ): Promise<void> {
      const request = await store.get(ownerUserId, id);
      if (request.status === "completed") return;
      if (request.status === "pending")
        throw new ApprovalRefusedError(personError("approval.still_waiting"));
      if (request.result?.deploymentRefusal)
        return finishRefusal(request, request.result.content, dependencies);
      const continuation = request.action.continuation;
      if (!continuation)
        throw new ApprovalRefusedError(
          personError("approval.conversation_unavailable"),
        );
      const inSource = <T>(run: () => T) =>
        withSourceThread(
          request.action.sourceThreadId ?? request.action.threadId,
          run,
        );
      let result = request.result;
      const refused =
        !result && dependencies.refusal
          ? await inSource(() => dependencies.refusal?.(request.action))
          : null;
      if (refused) {
        // Only the process that saves the refusal ends the request.
        if (
          !(await store.saveResult(
            ownerUserId,
            id,
            {
              content: refused,
              error: refused,
              deploymentRefusal: true,
              ...mailRefusedBeforeUse(request),
            },
            request.status,
          ))
        )
          return;
        return finishRefusal(request, refused, dependencies);
      }
      if (!result && request.status === "consumed") {
        /*
         * Started, and the process running it stopped before saving what happened. Repeating it
         * could do it twice, and refusing to answer left the conversation waiting forever, so the
         * Bot is told. Only the process that saves this answer continues the conversation.
         */
        const reason = OUTCOME_UNKNOWN;
        if (
          !(await store.saveResult(ownerUserId, id, {
            content: reason,
            error: reason,
          }))
        )
          return;
        result = { content: reason, error: reason };
      } else if (!result) {
        // #1095 : un refus avant envoi n'est valable que si personne n'a
        // pris l'accord entre la lecture de la demande et son enregistrement.
        let expectedStatus: ApprovalRecord["status"] = request.status;
        if (request.status === "denied")
          result = { content: DECLINED_BY_PERSON, error: DECLINED_BY_PERSON };
        else if (request.decision === "handled")
          result = { content: HANDLED_BY_PERSON };
        else {
          /*
           * A re-check that refuses is an answer, not a failure to retry. Thrown, the sweep retried
           * it until its attempts ran out, nothing was saved, and the conversation hung with the
           * request stuck in `approved`. Told to the Bot, the run continues. Anything else (a
           * database or network failure) still throws, so the sweep retries it.
           */
          let current: ApprovalAction | undefined;
          let refusal: string | undefined;
          let refusAvecCarte: ReturnType<typeof refusQuiPorteUneCarte>;
          let refusedUpdate: GristUpdateOutcome = "blocked";
          let retenue: { approvalId: string; digest: string } | undefined;
          try {
            if (
              request.action.toolRef === GRIST_ADD &&
              !(await gristAccess(ownerUserId, options.gristOrganizationsOf)(
                request.action,
                request.status,
              ))
            )
              throw new ApprovalRefusedError(
                personError("approval.no_longer_available"),
              );
            current = await inSource(() =>
              dependencies.validate(request.action),
            );
            if (
              current.actorId !== ownerUserId ||
              gristModeChanged(request.action, current) ||
              current.actionDigest !== request.action.actionDigest
            )
              throw new ApprovalRefusedError(
                personError("approval.target_changed"),
              );
            /*
             * Escouade (#409) : l'accord que cette demande a retenu, lu avant de la consommer. Une
             * panne de la base ici se réessaie, la demande encore `approved` ; lue après, elle
             * aurait laissé la demande consommée sans réponse, close au nouvel essai sans rien faire.
             */
            retenue = await accordRetenu(
              ownerUserId,
              request.action,
              continuation,
            );
            if (!(await store.consume(ownerUserId, id, current.actionDigest))) {
              // Un autre processus a pris l'accord ou a déjà répondu.
              // Seul un accord intact peut avoir perdu sa règle.
              const latest = await store.get(ownerUserId, id);
              if (latest.status !== "approved" || latest.result) return;
              throw new ApprovalRefusedError(
                personError("approval.rule_removed"),
              );
            }
          } catch (error) {
            if (!(error instanceof ApprovalRefusedError) && !isPermanent(error))
              throw error;
            if (error instanceof ApprovalRefusedError && error.gristWrite)
              refusedUpdate = error.gristWrite;
            refusAvecCarte =
              error instanceof ApprovalRefusedError
                ? refusQuiPorteUneCarte(error.message, request.action.botId)
                : undefined;
            refusal =
              refusAvecCarte?.error ??
              notDoneOnRecheck(
                error instanceof ApprovalRefusedError
                  ? error.message
                  : permanentReason(error),
              );
          }
          if (refusal !== undefined || !current) {
            const reason = refusal ?? NOT_DONE;
            result = {
              content: refusAvecCarte?.content ?? reason,
              error: reason,
              ...mailRefusedBeforeUse(request),
              ...updateResult(request.action, refusedUpdate),
              ...(request.action.toolRef === GRIST_ADD
                ? { gristAdd: "blocked" as const }
                : {}),
            };
          } else {
            expectedStatus = "consumed";
            const approved = current;
            try {
              const output = await withApprovalContext(continuation, () =>
                executionAuthority.run(
                  {
                    approvalId: id,
                    digest: approved.actionDigest,
                    owner: ownerUserId,
                    ...(retenue ? { retenue } : {}),
                  },
                  // Escouade (#83) : l'action validée s'inscrit dans la chaîne de sa demande.
                  () =>
                    avecChaine(request.action.chaine, () =>
                      inSource(() => dependencies.execute(approved)),
                    ),
                ),
              );
              const mail = mailOf(output);
              const verified = confirmedContent(output);
              const content =
                verified ??
                mailContent(output) ??
                eventContent(output) ??
                (typeof output === "string" ? output : JSON.stringify(output));
              if (content === undefined)
                throw new Error("The approved action returned no result.");
              result = {
                content,
                ...draftResult(request.action, output),
                ...(mail ? { mail } : {}),
                ...eventResult(request, output),
                ...additionResult(request.action, output),
                ...updateResult(
                  request.action,
                  verified !== undefined ? "confirmed" : "uncertain",
                ),
              };
            } catch (error) {
              const reason =
                error instanceof Error ? error.message : String(error);
              const mail = mailOf(error);
              // Escouade (#1418) : l'accès perdu entre la vérification et l'envoi, carte comprise.
              const refusAvecCarte =
                error instanceof ApprovalRefusedError
                  ? refusQuiPorteUneCarte(reason, request.action.botId)
                  : undefined;
              result = {
                content: refusAvecCarte?.content ?? reason,
                error: refusAvecCarte?.error ?? reason,
                ...(mail ? { mail } : {}),
                ...additionResult(request.action, error),
                ...updateResult(
                  request.action,
                  error instanceof ApprovalRefusedError && error.gristWrite
                    ? error.gristWrite
                    : "uncertain",
                ),
              };
            }
          }
        }
        // Saved by one process only: whichever saves the answer is the one that continues.
        if (!(await store.saveResult(ownerUserId, id, result, expectedStatus)))
          return;
      }
      const suite = await suiteUnique(
        request,
        continuation,
        result,
        dependencies,
      );
      if (!suite) return;
      await inSource(() =>
        dependencies.continue({
          approvalId: id,
          messageId: `approval:${id}`,
          ...suite,
        }),
      );
      await store.finish(ownerUserId, id);
    },
    /**
     * La reprise a épuisé ses essais. Une action commencée a pu aboutir,
     * même sans résultat enregistré. Le processus qui enregistre la réponse
     * reprend le fil.
     */
    async abandon(
      ownerUserId: string,
      id: string,
      reason: string,
      dependencies: Pick<
        ApprovalResumeDependencies,
        "continue" | "closeRefusal" | "runEnCours"
      >,
    ): Promise<void> {
      const request = await store.get(ownerUserId, id);
      if (request.status === "completed" || request.status === "pending")
        return;
      if (request.result?.deploymentRefusal)
        return finishRefusal(request, request.result.content, dependencies);
      const continuation = request.action.continuation;
      const inSource = <T>(run: () => T) =>
        withSourceThread(
          request.action.sourceThreadId ?? request.action.threadId,
          run,
        );
      let result = request.result;
      if (!result) {
        const text =
          request.status === "consumed"
            ? OUTCOME_UNKNOWN
            : notCarriedOut(reason);
        if (
          !(await store.saveResult(
            ownerUserId,
            id,
            {
              content: text,
              error: text,
            },
            request.status,
          ))
        )
          return;
        result = { content: text, error: text };
      }
      if (continuation) {
        const suite = await suiteUnique(
          request,
          continuation,
          result,
          dependencies,
        );
        if (!suite) return;
        await inSource(() =>
          dependencies.continue({
            approvalId: id,
            messageId: `approval:${id}`,
            ...suite,
          }),
        );
      }
      await store.finish(ownerUserId, id);
    },
  };
}

/**
 * Escouade (#1418) : la marque d'un refus, celle de `REFUSAL_MARKER` (`plugins/tools.ts`). Recopiée :
 * importer `tools.ts` ici refermerait une boucle d'imports par `plugin-store/calls.ts`, que
 * `execute.ts` évite déjà en la recevant de `index.ts`. Les tests d'intégration de Docs et de
 * Fichiers lisent la reprise avec la vraie marque.
 */
const MARQUE_DE_REFUS = "Refused.";

/**
 * Escouade (#1418) : un refus qui porte la carte d'une application, après « Autoriser une fois ».
 *
 * La connexion retirée, ou l'accès expiré chez le fournisseur (`invalid_grant`), refuse l'action
 * validée avec la marque `[connect-app]` en tête. Enveloppé dans « Not done: », comme les autres refus
 * de la reprise, il n'était plus lu comme un refus : la conversation ne dessinait pas la carte
 * « Reconnecter », et la personne ne savait pas quoi faire. Le collègue IA lit désormais ce que lit
 * un appel direct refusé (`failedCall` de `plugins/tools.ts`) : la marque du refus, puis la carte
 * adressée à ce collègue IA. Le résultat enregistré garde la carte sans la marque du refus : rejoué,
 * il repasse par `failedCall`, qui la remet une seule fois.
 */
function refusQuiPorteUneCarte(
  message: string,
  botId: string,
): { content: string; error: string } | undefined {
  if (!readConnectPrompt(message)) return undefined;
  const carte = addressedTo(message, botId);
  return { content: `${MARQUE_DE_REFUS} ${carte}`, error: carte };
}

/**
 * Failures the re-check will meet again on every try: the connector was removed, a saved argument no
 * longer parses, or a private-share check is waiting again. Retried, they only delayed the moment the
 * work item died and the conversation hung.
 */
function isPermanent(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === "ZodError" || error.name === "CatalogueEntryUnknownError")
    return true;
  return (
    error instanceof HeadlessToolSuspension &&
    !(error instanceof ApprovalValidated)
  );
}
function permanentReason(error: unknown): string {
  if (error instanceof HeadlessToolSuspension)
    return "it is waiting for another decision first.";
  if (error instanceof Error && error.name === "ZodError")
    return "the saved request no longer has a valid shape.";
  return "the app it needs is no longer available.";
}
/** A conversation answer as the browser reads it: what it allows, where, and how to turn it off. */
function publicGrant(grant: ApprovalConversationGrant) {
  return {
    id: grant.id,
    threadId: grant.threadId,
    botId: grant.botId,
    toolRef: grant.toolRef,
    effect: grant.effect,
    scope: grant.scope,
    ...(grant.account ? { account: grant.account } : {}),
    ...(grant.kind ? { kind: grant.kind } : {}),
    createdAt: grant.createdAt,
  };
}

/**
 * #1151 : le corps avant la coupe de l'aperçu, jamais l'objet, les destinataires
 * ou les autres arguments. La présence du lien ne dit rien des droits. Seul
 * le signal va à la carte, sans recopier une adresse masquée ou hors aperçu.
 */
function linksToDocs(action: ApprovalAction, origin: string | undefined) {
  return documentsCites(action, origin).length > 0;
}

/** #1151 : au plus autant de documents lus dans Docs pour une carte. */
export const MAX_DOCUMENTS_VERIFIES = 5;
/** #1151 : au plus autant de destinataires comparés aux accès d'un document. */
export const MAX_DESTINATAIRES_VERIFIES = 20;

/** #1151 : les documents de l'instance Docs que le corps cite par un lien direct, sans doublon. */
function documentsCites(action: ApprovalAction, origin: string | undefined) {
  if (
    !origin ||
    !(isMailDraft(action.toolRef) || action.toolRef === "messagerie/send_mail")
  )
    return [];
  const body = (action.args as { body?: unknown } | null)?.body;
  if (typeof body !== "string") return [];
  const ids: string[] = [];
  for (const address of directLinksInText(body)) {
    // L’analyseur rend des URL normalisées ou un marqueur de limite ou d’erreur.
    if (!address.startsWith(`${origin}/docs/`)) continue;
    const path = new URL(address).pathname;
    const match = /^\/docs\/([^/]+)\/?$/.exec(path);
    const id = match && documentIdSegment(match[1]);
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

// #1309. Les anciens résultats ne distinguent pas une redirection de
// Graph ou une écriture IMAP non confirmée. Garder la preuve à partir
// des nouveaux appels, sans transmettre de contenu supplémentaire au fil.
function draftResult(action: ApprovalAction, output: unknown) {
  if (!isMailDraft(action.toolRef)) return {};
  const saved =
    typeof output === "string"
      ? isMarkedUntrusted(output, "connector result")
      : directDraftSaved(output);
  return saved ? { draftSaved: true as const } : {};
}

function directDraftSaved(output: unknown) {
  return (
    output !== null &&
    typeof output === "object" &&
    "isError" in output &&
    output.isError === false &&
    "text" in output &&
    typeof output.text === "string" &&
    !!output.text
  );
}

// #1151. Après décision, garder le rappel uniquement pour le titulaire
// du brouillon effectivement enregistré. Ni l'accord ni le texte du fil
// ne confirment l'écriture.
function savedMailDraft(request: ApprovalRecord, ownerUserId: string) {
  const { action, decision, result } = request;
  const call = action.continuation;
  if (
    request.status !== "completed" ||
    !request.consumedAt ||
    (decision !== "allow_once" &&
      decision !== "allow_conversation" &&
      decision !== "allow_always") ||
    request.ownerUserId !== ownerUserId ||
    action.actorId !== ownerUserId ||
    action.effect !== "write" ||
    !isMailDraft(action.toolRef) ||
    action.toolRef !== `${action.scope}/create_draft` ||
    call?.toolName !== `mcp__${action.scope}__create_draft` ||
    call.toolCallId !== action.toolCallId ||
    call.threadId !== action.threadId ||
    call.runId !== action.runId ||
    !result ||
    result.error !== undefined ||
    result.deploymentRefusal ||
    typeof result.content !== "string"
  )
    return false;
  // La reprise conserve l'enveloppe de vendorAnswer. Un appel direct
  // conserve l'objet du connecteur, y compris en cas d'erreur.
  if (isMarkedUntrusted(result.content, "connector result")) return true;
  try {
    return directDraftSaved(JSON.parse(result.content));
  } catch {
    return false;
  }
}

/** L'adresse enregistrée sert seulement à vérifier l'instance configurée. */
function suiteOrigin(action: ApprovalAction, origins: SuiteOrigins) {
  const docs = action.toolRef === "lasuite-docs/create_document";
  if (!docs && action.toolRef !== "lasuite-drive/upload_file") return;
  const origin = docs ? origins.docsOrigin : origins.driveOrigin;
  const target = action.target as Record<string, unknown> | null;
  if (
    !origin ||
    !URL.canParse(origin) ||
    new URL(origin).origin !== origin ||
    !/^https?:\/\//.test(origin) ||
    target?.serverId !== (docs ? "lasuite-docs" : "lasuite-drive") ||
    action.scope !== target.serverId ||
    target.toolName !== (docs ? "create_document" : "upload_file") ||
    target.url !== origin + (docs ? DOCS_API_PATH : DRIVE_API_PATH)
  )
    return;
  return { origin, docs, target };
}

/**
 * #1049. Lien de consultation pour départager deux parents homonymes.
 * Le connecteur a lu titre et accès avant la carte. Ne rien reconstruire à
 * partir du texte du modèle ou de l'adresse enregistrée. Celle-ci sert
 * uniquement à écarter une demande d'une autre instance.
 */
function suiteDestinationUrl(
  action: ApprovalAction,
  args: unknown,
  origins: SuiteOrigins,
) {
  const instance = suiteOrigin(action, origins);
  if (!instance) return;
  const { docs, origin } = instance;
  const shown = args as Record<string, unknown> | null;
  if (!shown) return;
  const id = documentIdSegment(docs ? shown.parentId : shown.folderId);
  const title = docs ? shown.parentTitle : shown.folderTitle;
  const access = docs ? shown.parentAccess : shown.folderAccess;
  if (
    !id ||
    typeof title !== "string" ||
    !title.trim() ||
    typeof access !== "string" ||
    !access.trim()
  )
    return;
  return docs ? documentLink(origin, id) : itemLink(origin, id, true);
}

/**
 * #1282. Le reçu peut concerner un enfant ou un document à la racine.
 * La boîte privée confirme uniquement l'origine. Le résultat de l'outil
 * reste dans le fil où la personne a demandé la création.
 */
function docsReceiptOrigin(request: ApprovalRecord, origins: SuiteOrigins) {
  const { action, decision, result } = request;
  if (
    request.status !== "completed" ||
    !request.consumedAt ||
    decision !== "allow_once" ||
    action.effect !== "write" ||
    !result ||
    typeof result.content !== "string" ||
    !result.content ||
    result.error !== undefined ||
    result.deploymentRefusal
  )
    return;
  const instance = suiteOrigin(action, origins);
  if (instance?.docs && instance.target.effect === "write")
    return instance.origin;
}

function publicApproval(
  request: ApprovalRecord,
  origins: SuiteOrigins,
  ownerUserId: string,
) {
  const { action, ...record } = request;
  /*
   * Escouade (#232, point 2) : la carte d'un envoi reconnu (envoyer, partager, publier, un
   * identifiant) montre ses textes en entier dans Escouade, sans la coupe à 2 000 caractères.
   * Un secret qu'elle masquerait n'y arrive jamais : l'appel est refusé avant elle
   * (`recognizedSend` dans plugins/plugin-store/calls.ts). Slack et Teams gardent leur limite
   * (`shownWholeInChat`, delivery/opentag.ts).
   *
   * Escouade (#804) : de même, arguments et cible, la carte d'une action de l'ordinateur d'un
   * collègue IA ou d'un dossier de l'ordinateur de l'agent (`cardLimitsOf`, types.ts) : une
   * commande, une adresse, un texte tapé ou un fichier de plus de 2 000 caractères y était
   * coupé, et « Autoriser une fois » lançait l'action entière.
   */
  // #1284. Après la décision, revenir à l'aperçu ordinaire.
  const document =
    request.status === "pending" &&
    request.decision === null &&
    action.toolRef === "lasuite-docs/create_document"
      ? longDocsPreview(action.args)
      : undefined;
  const args =
    document ??
    approvalPreview(
      action.args,
      0,
      recognizedSend(action) ? WHOLE_TEXT_LIMITS : cardLimitsOf(action),
    );
  const mail = reviewedMail(request, args);
  const event = reviewedEvent(request);
  const savedDraft = savedMailDraft(request, ownerUserId);
  const docsOrigin = docsReceiptOrigin(request, origins);
  const destination =
    request.status === "pending" && request.decision === null
      ? suiteDestinationUrl(action, args, origins)
      : undefined;
  return {
    ...record,
    result: request.result
      ? action.toolRef === GRIST_UPDATE
        ? reviewedUpdate(request)
        : action.toolRef === GRIST_ADD
          ? reviewedAddition(request)
          : {
              error: request.result.error,
              ...(mail ? { mail } : {}),
              ...(event ? { event } : {}),
              ...(savedDraft && request.result.draftSaved === true
                ? { draftSaved: true as const }
                : {}),
            }
      : null,
    action: {
      botId: action.botId,
      toolRef: action.toolRef,
      effect: action.effect,
      scope: action.scope,
      threadId: action.threadId,
      /*
       * The owner's own call id, so the conversation can draw this request where the action was.
       * Escouade (#409) : celui de l'appel de la conversation (`continuation`), qui est aussi la clé
       * de la demande, sauf pour la carte d'un partage privé demandé à l'exécution d'un relais
       * validé : sa clé est à part, sa carte reste sous l'appel du relais.
       */
      toolCallId: action.continuation?.toolCallId ?? action.toolCallId,
      args,
      target: approvalPreview(action.target, 0, cardLimitsOf(action)),
      ...(request.status === "pending" &&
      request.decision === null &&
      request.ownerUserId === action.actorId &&
      action.scope === "messagerie" &&
      action.effect === "write" &&
      usesMailSender(action.toolRef) &&
      action.mailSender
        ? { mailSender: action.mailSender }
        : {}),
      ...(destination ? { suiteDestinationUrl: destination } : {}),
      ...(docsOrigin ? { docsOrigin } : {}),
      ...((request.status === "pending" || savedDraft) &&
      linksToDocs(action, origins.docsOrigin)
        ? { linksToDocs: true }
        : {}),
      ...(action.notionDestination
        ? { notionDestination: approvalPreview(action.notionDestination) }
        : {}),
      // The account the card names: "send email from dana@work.example on Gmail".
      ...(action.account ? { account: action.account } : {}),
      ...(action.policy
        ? {
            policy: {
              behaviour: action.policy.behaviour,
              source: action.policy.source,
              reason: action.policy.reason,
              /*
               * Escouade (#255) : de quoi écrire la raison dans la langue de l'interface. La carte
               * française dit le texte de l'identifiant, puis ce qui le suit (`reasonMore`).
               */
              ...(action.policy.reasonId
                ? { reasonId: action.policy.reasonId }
                : {}),
              ...(action.policy.reasonMore
                ? { reasonMore: action.policy.reasonMore }
                : {}),
              ...(action.policy.kind ? { kind: action.policy.kind } : {}),
              ...(action.policy.closed ? { closed: true } : {}),
            },
          }
        : {}),
    },
  };
}
