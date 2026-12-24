import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import {
  APPROVAL_CARD_DEPTH,
  APPROVAL_CARD_ENTRIES,
} from "@openbot/shared/approval-card-limits";
import { isFixedOutcome } from "@openbot/shared/approval-outcomes";
import type { ApprovalReasonId } from "@openbot/shared/approval-reasons";
import type {
  GristAddOutcome,
  GristUpdateOutcome,
} from "@openbot/shared/grist-update";
import type { EventReceipt } from "@openbot/shared/microsoft-event";
import type { NotionDestination } from "@openbot/shared/notion-approval";
import {
  failedRequest,
  invalidRequest,
  type PersonError,
  personError,
} from "@openbot/shared/person-messages";
import { ownApprovalTool } from "@openbot/shared/tool-name";
import {
  type ApprovalContinuation,
  currentApprovalContext,
  withApprovalContext,
} from "@openbot/toolkit/continuation";
import { z } from "zod";
import { chaineCourante, chaineDesProps } from "../agents/chaine";
import { sourceThreadId } from "../agents/source-thread";
import type { AuditEventInput, AuditInitiator } from "../audit";
import { cutAtCodeUnits } from "../channels/text";
import type { Database } from "../db/client";
import type { MailReceipt } from "./mail";
import {
  masquerLesSecrets,
  nommeUnSecret,
  SECRET_DANS_UN_NOM,
} from "./repere-secret";
import type { TourPartage } from "./un-seul-tour";

/**
 * `handled` answers a hand-off: the person did it themselves, so it is never executed for them.
 * `allow_conversation` allows this action now and for the rest of this conversation: the same tool,
 * the same Bot, the same target and account, in this conversation only (see `conversationGrant`).
 */
export type ApprovalDecision =
  | "allow_once"
  | "allow_conversation"
  | "allow_always"
  | "deny"
  | "handled";
export const APPROVAL_DECISIONS = [
  "allow_once",
  "allow_conversation",
  "allow_always",
  "deny",
  "handled",
] as const satisfies readonly ApprovalDecision[];
/**
 * The kinds of action OpenBot recognises by name and asks about whatever the person's own switch
 * says (`safetyRequirement` in ./policy). Escouade (#177) : each asks every time by default, with
 * Allow once and Deny only (`DEFAULT_ACTION_KIND_POLICY`). An admin can open each kind, or leave it to
 * the person (`ApprovalTeamSettings.actionKinds`).
 */
export type ActionKind =
  | "deleting"
  | "sending"
  | "sharing"
  | "publishing"
  | "payments"
  | "credentials"
  | "security_settings";
export const ACTION_KINDS = [
  "deleting",
  "sending",
  "sharing",
  "publishing",
  "payments",
  "credentials",
  "security_settings",
] as const satisfies readonly ActionKind[];
/**
 * What the admin lets members do about one kind of action. `open` asks, and the person can allow it
 * once, for the conversation, or always. `ask` (the default since Escouade #177, read and never
 * written: `DEFAULT_ACTION_KIND_POLICY`) asks every time, with Allow once and Deny only. `hand_off`
 * leaves it to the person to do themselves.
 */
export type ActionKindPolicy = "open" | "ask" | "hand_off";
export const ACTION_KIND_POLICIES = [
  "open",
  "ask",
  "hand_off",
] as const satisfies readonly ActionKindPolicy[];
/**
 * What a matching custom rule does, in Dot's four behaviours: take action without asking; take
 * action only when the person explicitly asked for that exact action in this run's request; ask
 * before taking action; hand it off to the person.
 */
export type RuleBehaviour = "allow" | "pre_approved" | "ask" | "hand_off";
export const RULE_BEHAVIOURS = [
  "allow",
  "pre_approved",
  "ask",
  "hand_off",
] as const satisfies readonly RuleBehaviour[];
/** Commands on the person's own computer. */
export type HostCommandPolicy = "ask" | "allow" | "never";
/** Why the gate settled an action the way it did; stored on the request and in the audit row. */
export type ApprovalPolicyOutcome = {
  behaviour: "allow" | "ask" | "hand_off" | "deny";
  /** Which layer decided: a built-in safety requirement, a rule, auto-review, or the default. */
  source:
    | "safety"
    | "team_rule"
    | "personal_rule"
    | "auto_review"
    | "default"
    /** The person already declined this action, or an equivalent, earlier in this conversation. */
    | "person_declined"
    /** The person allowed this action for the rest of this conversation (`conversationGrant`). */
    | "conversation"
    /**
     * A task started from a check-in item: every change it makes asks first, whatever the person's
     * "Ask before making changes" says (tasks/turn.ts). Kept apart from `default` so turning that
     * switch off, or saving an allow rule, never withdraws what a task is waiting on.
     */
    | "task";
  reason: string;
  /**
   * Escouade (#255, spec 11 §1) : l'identifiant de `reason` quand c'est une phrase fixe de la porte,
   * pour que la carte l'écrive dans la langue de l'interface (`app/src/lib/i18n/approval-reasons.ts`).
   * `reason` ne change pas : le modèle, le registre, Slack et Teams le lisent en anglais. Absent pour
   * une raison écrite par la relecture automatique, ou déjà en français.
   */
  reasonId?: ApprovalReasonId;
  /**
   * Escouade (#255) : ce que `naming` (policy.ts) ajoute après une raison qui a son identifiant, les
   * sites qu'autoriser ouvrira (outside-content.ts), précédés des destinataires d'un courriel que la
   * personne n'a pas écrits (destinataires-ecrits.ts, #1491 et #1806). Déjà en français, et déjà dans
   * `reason` : la carte française le met après la phrase de l'identifiant, pour ne jamais le perdre.
   */
  reasonMore?: string;
  ruleId?: string;
  /** The kind of action OpenBot recognised this as, where it is one (see `ActionKind`). */
  kind?: ActionKind;
  /**
   * The admin closed this kind to standing answers: it asks every time, so the card offers Allow
   * once and Deny only (`offersStandingRule`).
   *
   * Escouade : aussi une action toujours soumise (`always-ask.ts`), une lecture web après un contenu
   * tiers (`outside-content.ts`), une carte que demande une règle d'équipe (#132,
   * `teamRuleAsking` de `policy.ts`), celle d'une règle d'équipe « Agir si c'est déjà autorisé »
   * (#158, `teamRulePreApproving`), celle d'une règle personnelle qui bat les réponses durables, et
   * toute carte quand les règles personnelles sont désactivées (#169, `personalRuleBeating`) :
   * aucune réponse durable de la personne n'y prendrait effet. Et la carte d'un partage
   * d'information privée (#174, `PRIVATE_SHARE_POLICY` de proactive/private-share.ts), que la
   * personne doit voir à chaque fois.
   */
  closed?: true;
  /**
   * Escouade (#471) : la raison porte un avertissement à lire avant de décider. Aujourd'hui, celui
   * de la carte d'un partage privé dont un même contenu a peut-être déjà été envoyé
   * (`PRIVATE_SHARE_USED_BEFORE` de proactive/private-share.ts). La carte de Slack ou de Teams ne
   * montre pas la raison : une telle demande ne s'y autorise pas, et la messagerie renvoie vers
   * Escouade, dont la carte la montre (`notDecidedInChat` de delivery/opentag-agent.ts).
   */
  readReasonFirst?: true;
  review?: {
    verdict: "proceed" | "needs_approval" | "hand_off";
    preApproved: boolean;
    reason: string;
    /** The reviewer's safety classification; any value but `none` hands the action off. */
    safety?: "none" | "credentials" | "security_settings" | "payments";
    failedClosed?: boolean;
  };
};
export {
  type ApprovalContinuation,
  currentApprovalContext,
  withApprovalContext,
};

/**
 * #1904 : le nom d'un agenda, tel que le serveur d'agenda le donne, nettoyé. `ambiguous` : un autre
 * agenda de la personne se lit pareil, la carte ajoute alors l'identifiant.
 */
export type AgendaName = { id: string; name: string; ambiguous?: true };

export type ApprovalCandidate = {
  /** #1286. Adresse de départ de la carte privée, hors arguments, cible et règles de compte. */
  mailSender?: string;
  /** #1286. Ce même appel de brouillon a déjà une demande, même si la règle a changé. */
  existingMailDraft?: true;
  /** Dépôt depuis un connecteur personnel. La même carte couvre l'écriture à la racine du poste. */
  writesToComputer?: true;
  /** #569 : le nom lu pour la carte reste hors de la cible envoyée au registre et au relecteur. */
  notionDestination?: NotionDestination;
  /**
   * #1904 : les noms des agendas d'une écriture CalDAV, lus par le connecteur pour la carte. Hors des
   * arguments, où le modèle écrit, et hors de l'empreinte : l'accord porte sur l'identifiant, et un
   * agenda renommé entre l'accord et l'inscription reste le même agenda.
   */
  agendaNames?: AgendaName[];
  /** #1182 : le chemin des identifiants Fichiers reste hors des arguments publics. */
  driveFolderDigest?: string;
  /** #1095 : déjà liée à l'empreinte par verification.perimetre. Hors des arguments publics. */
  gristOrganizationId?: string;
  /** #1175 : preuve explicite du mode instance fournie par le connecteur.
   * L'absence d'organisation ne permet pas de reconnaître une ancienne carte. */
  gristInstance?: true;
  /** #1181 : origine et document canonique déterminés par le serveur avant l'accord. */
  gristAddScope?: {
    mode: "instance" | "services";
    organizationId: string;
    destinationId: string;
  };
  actorId: string;
  botId: string;
  toolRef: string;
  effect: string;
  scope: string;
  args: unknown;
  target?: unknown;
  continuation?: ApprovalContinuation;
  /**
   * A reviewed read of the person's own app: a tool on an app they connected with their own account,
   * named on a reviewed read list (`reviewedRead` in plugins/catalogue.ts). Chat goes on judging a
   * call by `effect`; in a task's conversation this is the one kind of call that runs without asking.
   * Not part of what the person approves, so not in the action's digest.
   */
  ownConnectionRead?: true;
  /**
   * The app marks this tool as destroying something: MCP's `destructiveHint`, or a broker's
   * destructive flag, as recorded when the app was listed (`mcpTools.destructive`). It asks as
   * deleting does, whatever the tool is called (see `safetyRequirement` in ./policy). A fact about
   * the tool, not about this call, so not in the action's digest.
   */
  destructive?: true;
  /**
   * The row the trail records for this action if the person denies it, built by the code that would
   * have carried it out, so a denial reads like that surface's other refusals and lands in the
   * Blocked view. Written once, with the decision, in the transaction that saves it. Not part of what
   * the person approves, so not in the action's digest.
   */
  declined?: AuditEventInput;
  /**
   * Which of the person's accounts at an app the call runs in, by the address the person knows it
   * by, where they hold more than one. Part of what makes two actions the same action: a call to one
   * mailbox is never answered by an approval, a denial or a saved rule about another.
   */
  account?: string;
  /**
   * Escouade (#586) : les arguments portent un texte confié en privé qui part peut-être vers une
   * autre personne : un relais vers le collègue IA d'une autre personne, ou dans le doute. Le
   * registre, lu par les administrateurs, ne garde alors de la décision de la porte aucune phrase
   * libre, ni celle du relecteur automatique, ni une raison bâtie sur les arguments : la ligne
   * `approval.evaluated` ne garde que la décision et ses champs codés (`outcomeAuRegistre` dans
   * ./raison-au-registre.ts), que le relecteur ait parlé ou non ; toute autre action relue, depuis
   * #620, seulement quand il a parlé. La carte de la personne, elle, garde la raison entière. Hors
   * de l'empreinte : ce n'est pas ce que la personne valide.
   */
  contenuPourAutrui?: true;
  /**
   * Escouade (#587) : le contraire, sans aucun doute : un relais vers un collègue IA privé de la même
   * personne (`botOfTheSamePerson`, la règle de #560). La ligne `approval.evaluated` garde la raison
   * du relecteur, seule action relue à la garder depuis #620, et porte la marque `ownerOnly`. Sans
   * elle, le lecteur du registre ne distingue pas cette ligne d'une ligne écrite avant #586, et en
   * retire la raison (../audit-partage-prive.ts). Hors de l'empreinte, comme `contenuPourAutrui`.
   */
  ownerOnly?: true;
};
export type ApprovalAction = ApprovalCandidate & {
  /** #1167, #1183. Seule la clôture à l'arrêt marque une demande historique
   * de modification ou d'ajout. Elle reste masquée après un changement de mode. */
  gristClosedByOperator?: true;
  /** Fil d'origine retenu par le serveur pour un relais ou un sous-agent. */
  sourceThreadId?: string;
  /** Une autorisation du seul connecteur ne retire pas la demande que le poste exige encore. */
  demandeDuPoste?: true;
  runId: string;
  threadId: string;
  toolCallId: string;
  actionDigest: string;
  /** Set by the gate. Absent on a request opened by older code, which may still auto-approve. */
  policy?: ApprovalPolicyOutcome;
  /**
   * The same action with its volatile parts removed (snapshot ids, element refs), so a retry of a
   * declined or still-pending action is recognised as the same thing.
   */
  equivalence?: string;
  /**
   * How many times the person had spoken in the conversation when this was asked. Escouade (#1848) :
   * pour une action refusée, quand elle l'a été : ce que la personne avait écrit avant de refuser
   * n'est pas une nouvelle demande.
   */
  userTurns?: number;
  /**
   * Escouade (#83) : la chaîne de la demande qui a demandé cette validation, gardée ici pour que la
   * reprise, et une relance depuis le navigateur, la reprennent. Hors de l'empreinte : ce n'est pas
   * ce que la personne valide.
   */
  chaine?: string;
  /**
   * Escouade (#409) : l'action validée que cette demande a retenue. Un passage de relais au collègue
   * IA d'une autre personne demande deux accords, chacun sur sa carte : celui de la personne qui
   * l'envoie (la porte des validations), puis celui du propriétaire de la conversation privée (le
   * partage privé). Le second n'est demandé qu'à l'exécution du premier, qui s'arrête là sans rien
   * envoyer. Sa demande nomme donc le premier accord, par son identifiant et son empreinte, pour que
   * sa reprise fasse partir ce même relais, et lui seul (`resume` dans ./service.ts). Hors de
   * l'empreinte : ce n'est pas ce que la personne valide sur cette carte.
   */
  actionRetenue?: { approvalId: string; actionDigest: string };
  /**
   * Escouade (#458) : l'appel qui a fait partir l'envoi qu'un « Autoriser une fois » permettait. Un
   * accord à usage unique ne fait partir qu'un envoi : le premier appel qui l'utilise l'inscrit ici
   * (`useOnce`), et l'accord ne sert plus à aucun autre. Hors de l'empreinte, et hors de la réponse
   * (`result`), que la reprise rend telle quelle à la conversation.
   */
  accordUtilisePar?: { runId: string; toolCallId: string };
};
export type ApprovalResult = {
  /** #663 : refus du déploiement, définitif même si la clôture a été interrompue. */
  deploymentRefusal?: true;
  draftSaved?: true;
  mail?: MailReceipt;
  event?: EventReceipt;
  content: string;
  error?: string;
  gristUpdate?: GristUpdateOutcome;
  gristAdd?: GristAddOutcome;
  gristAddedIds?: number[];
};
export type ApprovalRecord = {
  id: string;
  ownerUserId: string;
  action: ApprovalAction;
  status: "pending" | "approved" | "denied" | "consumed" | "completed";
  decision: ApprovalDecision | null;
  result: ApprovalResult | null;
  createdAt: Date;
  decidedAt: Date | null;
  consumedAt: Date | null;
  completedAt: Date | null;
};
/**
 * An action class and what happens to it. `botId`, `toolRef`, `effect` and `scope` (the target) are
 * exact values or globs where `*` matches anything, so `mcp/gmail/*` names every Gmail tool.
 */
export type ApprovalRule = {
  id: string;
  ownerUserId: string;
  botId: string;
  toolRef: string;
  effect: string;
  scope: string;
  behaviour: RuleBehaviour;
  /** The one account the rule is for, or null for the app whichever account; see `ruleMatches`. */
  account?: string | null;
  /**
   * The kind of action the rule was saved from, by "Always allow here" on that kind's card, or null.
   * An allow reaches an action of a kind only when it was saved from that kind (see `reachesKind`).
   */
  kind?: ActionKind | null;
  revokedAt: Date | null;
  createdAt: Date;
};
/**
 * "Allow for this conversation": one action (Bot, tool, target, account), in one conversation, for
 * one person. It ends when the person turns it off or deletes the conversation, and reaches no other
 * conversation, Bot or tool.
 */
export type ApprovalConversationGrant = {
  id: string;
  ownerUserId: string;
  threadId: string;
  /** The request it was given on. */
  approvalId: string;
  botId: string;
  toolRef: string;
  effect: string;
  scope: string;
  account: string | null;
  kind: ActionKind | null;
  createdAt: Date;
};
export type ApprovalTeamRule = Omit<ApprovalRule, "ownerUserId" | "kind"> & {
  createdBy: string | null;
};
export type ApprovalRuleInput = {
  botId: string;
  toolRef: string;
  effect: string;
  scope: string;
  behaviour: RuleBehaviour;
};
/**
 * Where saved rules came from, when they were not typed into the form: a sentence in plain English
 * that the deployment's model wrote them from, and the admin then saved. The boundary's own shape
 * (`PolicyAuthoring` in computer/policy-store.ts).
 */
export type ApprovalRuleAuthoring = { source: "english"; text: string };
/** Escouade (#97) : une transaction ouverte par un appelant du magasin des validations. */
export type ApprovalTransaction = Parameters<
  Parameters<Database["transaction"]>[0]
>[0];
export type ApprovalPreferences = {
  enabled: boolean;
  autoReview: boolean;
  hostCommands: HostCommandPolicy;
};
export type ApprovalTeamSettings = {
  enforceAutoReview: boolean;
  customRulesEnabled: boolean;
  hostCommandsCap: HostCommandPolicy;
  /** The kinds the admin closed. A kind not named is `open`. */
  actionKinds: Partial<Record<ActionKind, ActionKindPolicy>>;
};
/**
 * A save of the admin's guidance for auto-review: the words, or null to remove them, and the
 * independent reading of the words the admin saw before saving (./reviewer-guidance.ts).
 */
export type ReviewerGuidanceChange = {
  text: string | null;
  /** The admin's email, as the trail's other admin rows name them. */
  actor?: string;
  reading?: { summary: string | null; explanation: string };
};
/**
 * Escouade (#909, dixième lot) : un geste d'arrêt des validations (un réglage qui ne fait que
 * fermer, une règle resserrée ou révoquée, un accord retiré, une demande refusée) se fait même
 * registre en panne. Sa ligne s'écrit au mieux ; manquée, la réponse la compte, comme les autres
 * gestes d'arrêt (#522).
 */
export type LigneManquee = { notRecorded?: number };
/** Rules, preferences and team settings. Optional on the store so older fakes keep working. */
export type ApprovalPolicyStore = {
  preferences(ownerUserId: string): Promise<ApprovalPreferences>;
  setPreferences(
    ownerUserId: string,
    input: Partial<ApprovalPreferences>,
  ): Promise<ApprovalPreferences & LigneManquee>;
  teamSettings(): Promise<ApprovalTeamSettings>;
  setTeamSettings(
    by: string,
    input: Partial<ApprovalTeamSettings>,
  ): Promise<ApprovalTeamSettings & LigneManquee>;
  teamRules(): Promise<ApprovalTeamRule[]>;
  createRule(
    ownerUserId: string,
    input: ApprovalRuleInput,
  ): Promise<ApprovalRule>;
  createTeamRule(
    by: string,
    input: ApprovalRuleInput,
  ): Promise<ApprovalTeamRule>;
  /** Owner-scoped: another person's rule id is not found. */
  updateRule(
    ownerUserId: string,
    id: string,
    input: Partial<ApprovalRuleInput>,
  ): Promise<ApprovalRule & LigneManquee>;
  updateTeamRule(
    by: string,
    id: string,
    input: Partial<ApprovalRuleInput>,
  ): Promise<ApprovalTeamRule & LigneManquee>;
  revokeTeamRule(by: string, id: string): Promise<LigneManquee | undefined>;
  /**
   * Several team rules saved as one change, as a description in English writes them: all or none,
   * with one row on the trail naming who saved them, the team rules before and after, and the
   * sentence they were written from. Optional so older fakes keep working.
   *
   * Escouade (#97, spec 02 §2) : `within`, la transaction d'un appelant qui écrit autre chose avec
   * ces règles. L'installation d'une fiche du catalogue écrit le collègue, son origine et ses règles
   * ensemble ou pas du tout : les règles s'écrivent alors dans sa transaction, avec la même ligne
   * unique au registre, au lieu d'en ouvrir une à part qui validerait seule.
   *
   * Escouade (#98) : `context`, ce que la ligne du registre dit en plus de d'où viennent ces règles
   * (`via: "catalogue"`, la fiche, sa version, l'installation), comme le fait déjà la révocation
   * (`revokeTeamRulesWithin`). Il ne change rien à ce qui est écrit dans les règles.
   */
  createTeamRules?(
    by: string,
    input: readonly ApprovalRuleInput[],
    authoring?: ApprovalRuleAuthoring,
    within?: ApprovalTransaction,
    context?: Record<string, unknown>,
  ): Promise<ApprovalTeamRule[]>;
  /**
   * The newest requests across every person, for replaying candidate rules over what people were
   * asked and what they answered. Admin reads only. Optional so older fakes keep working.
   */
  recentRequests?(limit: number): Promise<ApprovalRecord[]>;
  /**
   * The newest requests of one person, for the replay of the admin's guidance for auto-review over
   * the admin's own requests. Optional so older fakes keep working.
   *
   * Escouade (#646) : le banc des consignes ne lit que les demandes de celui qui le lance. Une consigne
   * faite exprès devinait le contenu des demandes des autres, ligne par ligne ou par un total.
   */
  recentRequestsOf?(
    ownerUserId: string,
    limit: number,
  ): Promise<ApprovalRecord[]>;
  /**
   * The admin's guidance for auto-review, or null for none. Read by the gate for every review and by
   * the admin's screen; never part of what members read. Optional so older fakes keep working.
   */
  reviewerGuidance?(): Promise<string | null>;
  /**
   * Save the admin's guidance, or remove it with `text: null`, with one `approval.guidance_changed`
   * row naming who, the guidance before and after, and how it was read when it was saved.
   */
  setReviewerGuidance?(
    by: string,
    change: ReviewerGuidanceChange,
  ): Promise<string | null>;
  /** The newest request in this conversation for an equivalent action, other than this call. */
  findEquivalent(input: {
    ownerUserId: string;
    threadId: string;
    equivalence: string;
    excludeToolCallId: string;
  }): Promise<ApprovalRecord | undefined>;
  /**
   * Close this person's pending requests that `match` selects without executing them: the waiting
   * conversation is resumed with `reason` as the result, and each is audited.
   *
   * `resume: false` closes them and carries nothing on, for a run that has already ended and been
   * answered another way: a subagent's, which handed its action back to the Bot that started it.
   */
  withdrawPending(
    ownerUserId: string,
    reason: string,
    match: (action: ApprovalAction) => boolean,
    options?: { resume?: boolean },
  ): Promise<string[]>;
  /**
   * The person's "Allow for this conversation" answers still in force in this conversation: not
   * turned off, and the conversation not deleted. Optional so older fakes keep working.
   */
  conversationGrants?(
    ownerUserId: string,
    threadId: string,
  ): Promise<ApprovalConversationGrant[]>;
  /** Every one of this person's conversation answers still in force, for the inbox. */
  allConversationGrants?(
    ownerUserId: string,
  ): Promise<ApprovalConversationGrant[]>;
  /** Turn one off. Owner-scoped: another person's id is not found. Audited, at best (#909). */
  revokeConversationGrant?(
    ownerUserId: string,
    id: string,
  ): Promise<LigneManquee | undefined>;
  /** One audit row per settled action, so every verdict can be read back. */
  recordDecision(input: {
    ownerUserId: string;
    botId: string;
    toolRef: string;
    effect: string;
    scope: string;
    outcome: ApprovalPolicyOutcome;
    initiator?: AuditInitiator;
    /** What the action was aimed at, so the row can name the file or page it was about. */
    target?: unknown;
    /**
     * The call this verdict is about, where it came from a conversation. A request the gate opens
     * for the same call carries the same two ids, so a replay counts the verdict and its request as
     * the one action they are (approvals/rule-backtest.ts).
     */
    call?: { runId: string; toolCallId: string };
    /**
     * Escouade (#587) : la raison reste parce que le texte ne quitte pas la personne
     * (`ApprovalCandidate.ownerOnly`). La ligne porte alors la marque `ownerOnly`, que lit le
     * lecteur du registre.
     */
    ownerOnly?: true;
  }): Promise<void>;
};
export type ApprovalPermit = {
  replay?: unknown;
  complete(result: unknown): Promise<void>;
};
export type ApprovalGate = (
  candidate: ApprovalCandidate,
) => Promise<ApprovalPermit | undefined>;
export type ApprovalStore = {
  enabled(ownerUserId: string): Promise<boolean>;
  setEnabled(ownerUserId: string, enabled: boolean): Promise<void>;
  open(
    action: ApprovalAction,
    replacesGristRequestId?: string,
    /** Réservé au serveur. Consigner une consultation sans jamais offrir de décision. */
    retraitConsultation?: string,
  ): Promise<ApprovalRecord>;
  get(ownerUserId: string, id: string): Promise<ApprovalRecord>;
  list(ownerUserId: string): Promise<ApprovalRecord[]>;
  /** Refuser se fait même registre en panne, et compte ses lignes manquées (#909). */
  decide(
    ownerUserId: string,
    id: string,
    decision: ApprovalDecision,
    /** Escouade (#1848) : combien de fois la personne a écrit depuis l'ouverture de la carte. */
    parolesDepuis?: number,
  ): Promise<ApprovalRecord & LigneManquee>;
  /** Seul un accord encore approuvé et sans résultat peut être consommé. */
  consume(ownerUserId: string, id: string, digest: string): Promise<boolean>;
  /** Le premier résultat gagne. Si un statut est requis, il est vérifié
   * dans la même écriture, notamment face à une consommation concurrente. */
  saveResult(
    ownerUserId: string,
    id: string,
    result: ApprovalResult,
    expectedStatus?: ApprovalRecord["status"],
  ): Promise<boolean>;
  finish(ownerUserId: string, id: string): Promise<void>;
  rules(ownerUserId: string): Promise<ApprovalRule[]>;
  /** Révoquer une règle qui autorise se fait même registre en panne (#909). */
  revoke(ownerUserId: string, id: string): Promise<LigneManquee | undefined>;
  /**
   * Whether this thread is the conversation of a task the person started from a check-in item,
   * where every change asks first. Absent where there are no tasks.
   */
  asksEveryChange?(ownerUserId: string, threadId: string): Promise<boolean>;
  /**
   * Escouade (#458) : utilise, une seule fois, l'accord de cette demande pour l'envoi de cet appel.
   * Sous verrou : `usable` dit si l'accord peut encore servir, lu sur la ligne verrouillée ; le premier
   * appel qui l'utilise est inscrit (`accordUtilisePar`). `same` : cet appel l'a déjà utilisé ;
   * `other` : un autre appel ; `unusable` : il ne peut pas servir, ou la demande n'existe pas. Absente
   * d'un magasin, aucun accord à usage unique ne sert : le contrôle redemande.
   */
  useOnce?(
    ownerUserId: string,
    id: string,
    call: { runId: string; toolCallId: string },
    usable: (record: ApprovalRecord) => boolean,
  ): Promise<"claimed" | "same" | "other" | "unusable">;
  /**
   * Escouade (#524, point 4) : les « Autoriser une fois » de cette personne qui ont une réponse, pour
   * ce contenu (`actionDigest`) de cet outil, dans cette conversation, hors de la demande `exceptId` :
   * de quoi dire si ce contenu a peut-être déjà été envoyé (`privateShareUsedBefore` de
   * proactive/private-share.ts), quel que soit le nombre de demandes ouvertes depuis. `list` n'en
   * rend que les 100 dernières. Par l'index partiel des demandes autorisées une fois
   * (`approval_requests_allow_once_idx`), les {@link SERVED_LIKE_LIMIT} plus récentes. Absente d'un
   * magasin, seules les demandes de `list` sont lues.
   */
  servedLike?(
    ownerUserId: string,
    key: {
      toolRef: string;
      actionDigest: string;
      threadId: string;
      exceptId?: string;
    },
  ): Promise<ApprovalRecord[]>;
  /**
   * Escouade (#1845) : un tour que plusieurs cartes ont arrêté ne repart qu'une fois
   * (./un-seul-tour.ts). Absent d'un magasin, chaque réponse relance le tour, comme pour une carte
   * seule.
   */
  tour?: TourPartage;
  policy?: ApprovalPolicyStore;
};
/**
 * Escouade (#524, point 4) : combien de demandes {@link ApprovalStore.servedLike} rend au plus. Ce
 * sont toutes des « Autoriser une fois » d'un même contenu, dans une même conversation, qui ont une
 * réponse : un accord qui a servi, ou un accord dont la reprise a échoué ou que personne n'a pris.
 * Il en faudrait plus de vingt de ces deux dernières sortes, plus récentes que l'envoi, pour qu'il
 * échappe à l'avertissement.
 */
export const SERVED_LIKE_LIMIT = 20;
/** Whether an approval may be answered with "Always allow here". Shared with the browser. */
export { offersStandingRule } from "@openbot/shared/standing-rule";
export class ApprovalRefusedError extends Error {
  /**
   * Escouade (#196) : la réponse que la route donne à la personne, un code du catalogue
   * (`shared/person-messages.ts`) ; `message` en est la phrase `error`, mot pour mot, celle que lit
   * aussi le collègue IA. Un refus qu'une personne peut voir, depuis une route de `/api/approvals`,
   * porte son code. Une phrase seule prend `request.invalid` et garde sa phrase dans `error` : un
   * refus qu'aucune personne ne lit par son code (rendu au collègue IA par `/computer/:botId`, qui
   * lit `error`, ou levé pendant la reprise d'une action ou d'une réponse), ou une saisie que
   * l'interface n'envoie pas.
   */
  readonly body: PersonError;
  constructor(
    refusal: string | PersonError,
    readonly gristWrite?: "conflict" | "unmatched" | "blocked",
  ) {
    const body =
      typeof refusal === "string" ? invalidRequest(refusal) : refusal;
    super(body.error);
    this.body = body;
    this.name = "ApprovalRefusedError";
  }
}
/**
 * The policy wants to ask, and the call arrived with no conversation to ask in.
 *
 * A browser sends a Bot's look at a page (a navigation, a snapshot) straight to the computer; only its
 * changes travel through the approval route that carries the conversation. A rule can still ask about
 * a look. Marked apart from other refusals so the computer routes can say so, and the browser can send
 * the same call again through that route, where the person is asked, instead of handing the Bot a
 * refusal it can only apologise for.
 */
export class ApprovalNeedsConversationError extends ApprovalRefusedError {
  constructor() {
    super(
      "This action needs your approval, but it was not started from a conversation that can ask you. Nothing was done. Ask for it in a chat with this Bot, or change your rules in Settings → Approvals.",
    );
    this.name = "ApprovalNeedsConversationError";
  }
}
/**
 * This same call was answered already: it was denied, it failed, or its approval was used. What it
 * got then is what it gets now. Nothing new was turned away, so the action's code records nothing new.
 */
export class ApprovalAlreadyAnsweredError extends ApprovalRefusedError {
  constructor(message: string) {
    super(message);
    this.name = "ApprovalAlreadyAnsweredError";
  }
}
export class ApprovalNotFoundError extends Error {
  readonly body = personError("approval.not_found");
  constructor() {
    super(personError("approval.not_found").error);
    this.name = "ApprovalNotFoundError";
  }
}
/**
 * Escouade (#196) : la réponse d'une erreur des routes des validations, avec son code du catalogue
 * (`shared/person-messages.ts`) ; `error` garde le message, mot pour mot. Un refus et une demande
 * introuvable portent le leur, une saisie refusée par le schéma prend `request.invalid`, une panne
 * inattendue `request.failed`. Le statut ne change pas : chaque route garde le sien.
 */
export function approvalErrorBody(error: Error): PersonError {
  if (
    error instanceof ApprovalRefusedError ||
    error instanceof ApprovalNotFoundError
  )
    return error.body;
  if (error instanceof z.ZodError) return invalidRequest(error.message);
  return failedRequest(error.message);
}
/**
 * Escouade (#196) : une phrase fixe relayée (l'échec du modèle d'un assistant, le refus de consignes),
 * par le code du catalogue dont c'est la phrase anglaise ; une autre garde `request.failed`.
 */
export function relayedRefusal(
  message: string,
  known: readonly PersonError[],
): PersonError {
  return known.find((body) => body.error === message) ?? failedRequest(message);
}
/** What an action's approval rows name it by: the file, the page, the command, the folder. */
export type TargetSubject = {
  file?: string;
  page?: string;
  command?: string;
  folder?: string;
};
/**
 * The file or page an action was aimed at, for its approval rows on the trail: without it a decision
 * names a tool and a folder, and nobody can tell which of the actions beside it it was about.
 *
 * Escouade (#803, suite de #794) : chaque champ tel qu'une carte de validation le montrerait,
 * secret masqué (`maskSecretsInText`, `[private value]`), comme la carte masque toute la cible
 * (`approvalPreview(action.target, 0, cardLimitsOf(action))`, `publicApproval` dans service.ts). Le
 * texte reste entier, comme sur la carte d'une action d'un ordinateur depuis #804. Sans cela, la
 * ligne `approval.evaluated` ou `approval.person_decided` d'un clic sur une page dont l'adresse
 * porte un jeton (`?token=…`) le gardait en clair, lisible par tout administrateur au registre et
 * dans ses exports, quand la ligne `computer.*` de la même action le masquait depuis #794. Sans
 * secret, le texte est le même. Les écrans qui rejouent les règles ou les consignes du relecteur
 * nomment l'action par ce même sujet, masqué de même ; ce qu'ils décident ne le lit pas (voir
 * `rule-backtest.ts` et `reviewer-guidance.ts`). Les empreintes d'une demande (`actionDigest`,
 * `equivalenceOf`) restent calculées sur l'action entière : voir `approvalAction`.
 */
export function targetSubject(target: unknown): TargetSubject {
  if (!target || typeof target !== "object") return {};
  const { filePath, pageUrl, grantId, displayName, relativePath, command } =
    target as {
      filePath?: unknown;
      pageUrl?: unknown;
      grantId?: unknown;
      displayName?: unknown;
      relativePath?: unknown;
      command?: unknown;
    };
  /*
   * A folder on the person's computer (`host-access/broker.ts`): the file in it, the command, and
   * the folder by its name. Without them the row named only its scope, the grant's id, and Activity
   * read "Save a file  host-grant-15407-1794112361547002000".
   */
  const folder = typeof grantId === "string";
  const subject: Record<string, string> = {
    ...(typeof filePath === "string" && filePath ? { file: filePath } : {}),
    ...(folder &&
    typeof relativePath === "string" &&
    relativePath &&
    relativePath !== "."
      ? { file: relativePath }
      : {}),
    ...(typeof pageUrl === "string" && pageUrl ? { page: pageUrl } : {}),
    ...(folder && typeof command === "string" && command ? { command } : {}),
    ...(folder && typeof displayName === "string" && displayName
      ? { folder: displayName }
      : {}),
  };
  // Escouade (#803) : tout champ, et tout champ ajouté plus tard, masqué comme sur la carte.
  return Object.fromEntries(
    Object.entries(subject).map(([field, text]) => [
      field,
      maskSecretsInText(text),
    ]),
  ) as TargetSubject;
}
export function parseApprovalResult(value: unknown): {
  content: string;
  error?: string;
} {
  if (typeof value === "string") return { content: value };
  if (
    value &&
    typeof value === "object" &&
    "content" in value &&
    typeof value.content === "string"
  ) {
    if (
      "error" in value &&
      value.error !== undefined &&
      typeof value.error !== "string"
    )
      throw new ApprovalRefusedError("The saved tool error is invalid.");
    return {
      content: value.content,
      ...("error" in value && typeof value.error === "string"
        ? { error: value.error }
        : {}),
    };
  }
  throw new ApprovalRefusedError("The saved tool result is invalid.");
}
export function parseApprovalContinuation(
  value: unknown,
): ApprovalContinuation {
  if (!value || typeof value !== "object")
    throw new ApprovalRefusedError(
      personError("approval.conversation_unavailable"),
    );
  const input = value as Partial<ApprovalContinuation>;
  if (
    typeof input.toolCallId !== "string" ||
    !input.toolCallId ||
    typeof input.toolName !== "string" ||
    !input.toolName
  )
    throw new ApprovalRefusedError(
      "The interrupted tool identity is unavailable.",
    );
  const parsed = RunAgentInputSchema.safeParse({ ...input, tools: [] });
  if (!parsed.success)
    throw new ApprovalRefusedError("The interrupted conversation is invalid.");
  return {
    runId: parsed.data.runId,
    threadId: parsed.data.threadId,
    toolCallId: input.toolCallId,
    toolName: input.toolName,
    args: input.args,
    messages: parsed.data.messages,
    state: parsed.data.state,
    context: parsed.data.context,
    forwardedProps: parsed.data.forwardedProps,
    ...(input.initiator ? { initiator: input.initiator } : {}),
  };
}
function canonical(value: unknown): string {
  if (value === null || typeof value !== "object")
    return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`)
    .join(",")}}`;
}
export function approvalAction(candidate: ApprovalCandidate): ApprovalAction {
  const continuation = candidate.continuation ?? currentApprovalContext();
  if (
    !continuation?.runId ||
    !continuation.threadId ||
    !continuation.toolCallId
  )
    throw new ApprovalNeedsConversationError();
  if (
    ![
      candidate.actorId,
      candidate.botId,
      candidate.toolRef,
      candidate.effect,
      candidate.scope,
    ].every((value) => typeof value === "string" && value.trim())
  )
    throw new ApprovalRefusedError("The action identity is incomplete.");
  /*
   * Escouade (#803) : sur l'action entière, jamais sur le texte masqué que gardent le registre et la
   * carte. Cette empreinte vérifie que l'action lancée est celle que la personne a autorisée
   * (`consume`) : calculée sur `?token=[private value]`, un accord donné pour un jeton aurait servi à
   * l'action portant un autre jeton. Elle reste dans la demande (`approval_requests`), jamais au
   * registre. De même pour l'empreinte des actions équivalentes (`equivalenceOf`, service.ts).
   */
  const actionDigest = createHash("sha256")
    .update(
      canonical({
        actorId: candidate.actorId,
        botId: candidate.botId,
        toolRef: candidate.toolRef,
        effect: candidate.effect,
        scope: candidate.scope,
        args: candidate.args,
        target: candidate.target,
        ...(candidate.mailSender ? { mailSender: candidate.mailSender } : {}),
        ...(candidate.driveFolderDigest
          ? { driveFolderDigest: candidate.driveFolderDigest }
          : {}),
        ...(candidate.gristAddScope
          ? { gristAddScope: candidate.gristAddScope }
          : {}),
        ...(candidate.notionDestination
          ? { notionDestination: candidate.notionDestination }
          : {}),
        // Only where there is one, so a request opened before accounts were named keeps its digest.
        ...(candidate.account ? { account: candidate.account } : {}),
      }),
    )
    .digest("hex");
  const chaine =
    chaineDesProps(continuation.forwardedProps) ?? chaineCourante();
  const origin = sourceThreadId();
  return {
    ...candidate,
    ...(origin && origin !== continuation.threadId
      ? { sourceThreadId: origin }
      : {}),
    continuation,
    runId: continuation.runId,
    threadId: continuation.threadId,
    toolCallId: continuation.toolCallId,
    actionDigest,
    ...(chaine ? { chaine } : {}),
  };
}

/**
 * Escouade : le plus long texte qu'une carte de validation montre en entier (en unités UTF-16) ;
 * au-delà, l'aperçu est coupé. Voir {@link shownWhole}.
 */
export const APPROVAL_PREVIEW_CHARS = 2000;

/**
 * Escouade : vrai quand la carte de validation montre ces arguments tels quels. Rien n'est coupé
 * (texte trop long, plus de vingt champs ou éléments, trop de niveaux) et rien n'est masqué (une
 * valeur qui ressemble à un mot de passe ou une clé). Ce que d'autres voient dès la création doit
 * l'être : voir `notShownWholeRefusal` dans `always-ask.ts`.
 */
export function shownWhole(args: unknown): boolean {
  return isDeepStrictEqual(approvalPreview(args), args);
}

/**
 * Escouade (#232) : ce que l'aperçu des validations coupe. Sur une carte ordinaire, tout
 * ({@link CARD_LIMITS}) : un texte au-delà de {@link APPROVAL_PREVIEW_CHARS}, plus de
 * `APPROVAL_CARD_ENTRIES` champs ou éléments, plus de `APPROVAL_CARD_DEPTH` niveaux d'imbrication
 * (`shared/approval-card-limits.ts`). La carte d'un envoi reconnu montre ses textes en entier dans
 * Escouade ({@link WHOLE_TEXT_LIMITS}, `publicApproval` dans service.ts), et ne s'ouvre pas quand
 * elle couperait autre chose ({@link shownWholeOnSendCard}, #485). La carte d'une action d'un
 * ordinateur les montre aussi en entier ({@link cardLimitsOf}, #804). Le masquage des secrets, lui,
 * vaut toujours.
 */
export type ApprovalPreviewLimits = {
  /** Coupe un texte plus long que {@link APPROVAL_PREVIEW_CHARS}. */
  cutText: boolean;
  /**
   * `APPROVAL_CARD_ENTRIES` champs ou éléments au plus, `APPROVAL_CARD_DEPTH` niveaux d'imbrication
   * au plus.
   */
  bounded: boolean;
};
export const CARD_LIMITS: ApprovalPreviewLimits = {
  cutText: true,
  bounded: true,
};
export const WHOLE_TEXT_LIMITS: ApprovalPreviewLimits = {
  cutText: false,
  bounded: true,
};
/**
 * Escouade (#804, suite de #232) : les limites de l'aperçu que reçoit la carte d'une action, pour sa
 * cible, et pour ses arguments hors envoi reconnu (ceux d'un envoi reconnu reçoivent toujours
 * {@link WHOLE_TEXT_LIMITS}, `publicApproval` dans service.ts).
 *
 * Une action de l'ordinateur d'un collègue IA (`computer_*`, `govern` dans `computer/gateway.ts`) ou
 * d'un dossier que l'agent a partagé depuis son ordinateur (`host/*`, `callHost` dans
 * `host-access/broker.ts`) arrive à l'interface avec ses textes en entier, arguments et cible, comme
 * un envoi reconnu : la commande, l'adresse (lien suivi compris, dans `target.pageUrl`), le texte
 * tapé, le contenu et le chemin d'un fichier. Au-delà de {@link APPROVAL_PREVIEW_CHARS} caractères,
 * la carte les coupait, et « Autoriser une fois » lançait l'action entière, fin comprise, que la
 * personne n'avait pas lue. La carte dessine les arguments (`ApprovalDetails`, dans la conversation
 * pour toute action d'un ordinateur, même prédicat `ownApprovalTool`) ; de la cible, elle dessine
 * l'adresse qu'ouvrira un lien suivi (`followedAddress`, `shared/tool-name.ts`, #819).
 *
 * Montrer plutôt que refuser avant la carte, comme #485 : une action de l'ordinateur ne porte que des
 * textes, dans un appel aux champs fixes, que la carte peut montrer en entier ; ses listes et son
 * imbrication restent bornées comme ailleurs. Un refus aurait aussi valu là où aucune carte ne
 * s'ouvre : une navigation, qui est une lecture, une règle « Agir sans demander », ou une commande
 * et une frappe quand « Vigilance renforcée » est désactivée. Il aurait bloqué sans recours une
 * frappe longue, car une frappe remplace le contenu du champ. Et il aurait reporté une commande
 * longue sur l'écriture du fichier qu'elle lance, dont la carte devait de toute façon montrer le
 * contenu en entier.
 *
 * Les autres cartes gardent {@link CARD_LIMITS}. Slack et Teams gardent leur limite
 * (`shownWholeInChat`, delivery/opentag.ts). Le masquage d'un secret vaut toujours.
 */
export function cardLimitsOf(action: {
  toolRef: string;
}): ApprovalPreviewLimits {
  return ownApprovalTool(action.toolRef) ? WHOLE_TEXT_LIMITS : CARD_LIMITS;
}
const MASK_ONLY: ApprovalPreviewLimits = { cutText: false, bounded: false };
/** Même sans limite, l'aperçu s'arrête là : ce qui est plus profond compte comme caché. */
const DEEPEST = 64;

export function approvalPreview(
  args: unknown,
  depth = 0,
  limits: ApprovalPreviewLimits = CARD_LIMITS,
): unknown {
  if ((limits.bounded && depth > APPROVAL_CARD_DEPTH) || depth > DEEPEST)
    return "…";
  // Escouade (#485) : les éléments d'une liste, ou les champs, que la carte montre au plus.
  const most = limits.bounded ? APPROVAL_CARD_ENTRIES : undefined;
  if (Array.isArray(args))
    return args
      .slice(0, most)
      .map((value) => approvalPreview(value, depth + 1, limits));
  if (args && typeof args === "object") {
    const entries = Object.entries(args);
    return Object.fromEntries(
      entries.slice(0, most).map(([key, value]) => [
        key,
        // Secrets by name. Not `text` or `content`: what is typed, written or sent is exactly
        // what the person is approving, and hiding it let a Bot get "Allow once" on a payload
        // nobody could see. Secret-looking values inside it are still masked below.
        // Escouade (#483) : sauf un nom connu qui n'en nomme pas (`max_tokens`, `passengers`).
        nommeUnSecret(key, SECRET_DANS_UN_NOM)
          ? "[private value]"
          : approvalPreview(value, depth + 1, limits),
      ]),
    );
  }
  if (typeof args === "string")
    return maskSecretsInText(
      limits.cutText && args.length > APPROVAL_PREVIEW_CHARS
        ? `${cutAtCodeUnits(args, APPROVAL_PREVIEW_CHARS - 1)}…`
        : args,
    );
  return args;
}

/**
 * Ce que l'aperçu masque dans un texte : `password=…`, `token: …`, `api_key=…`, `Bearer …`.
 *
 * Escouade (#818) : idempotent. Appliqué à un texte qu'il a déjà masqué, il le rend tel quel. Le
 * lecteur du registre masque à la lecture les lignes écrites avant #794 et #803
 * (`audit-secrets-masques.ts`), et lit aussi celles d'après, déjà masquées à l'écriture. Sans cela,
 * `token=[private value]` y devenait `token=[private value] value]` : le masque prend tout jusqu'à
 * un espace ou un `;`, et `[private value]` en contient un. Un masque déjà posé est `[private value]`
 * juste après le nom du secret (ou après `Bearer`), suivi d'un espace, d'un `;` ou de la fin du
 * texte, comme le laisse un premier passage. Tout autre texte à cette place, même s'il commence par
 * `[private value]`, est masqué comme avant.
 *
 * Escouade (#483) : rien de ce qui ne peut pas porter de secret. Ni un nom connu qui n'en nomme pas
 * (`pageToken=…` dans une adresse, `$skiptoken=…`, `next_page_token=…`), ni une valeur qui ne porte
 * qu'un nom, du code ou rien (`Bearer $API_TOKEN`, `password = getpass.getpass()`,
 * `grep "password="`), ni le port d'une adresse (`http://vault-token:8200/`). `X-Amz-Security-Token=…`
 * reste masqué (décision du pilote sur la PR 842), comme `bearer` dans une phrase. Le masque se
 * repasse jusqu'à ce que le texte ne change plus : il est idempotent par construction, quelle que
 * soit la forme permise qu'un premier masque rend illisible. Voir `repere-secret.ts`.
 */
export function maskSecretsInText(text: string): string {
  return masquerLesSecrets(text);
}

/**
 * Escouade (#818) : le message d'erreur d'une action ou la raison de son refus, tels que le registre
 * les garde (`failure`, `reason`). Ils peuvent citer l'adresse, la commande ou le chemin de l'action,
 * et sont masqués comme la carte les masquerait ({@link maskSecretsInText}). Sauf une phrase que le
 * produit écrit lui-même, ou son début (`isFixedOutcome`) : elle ne cite rien de l'action, et l'écran
 * la traduit mot pour mot. `SECRET_HIDDEN_ON_CARD`, la raison du refus de #721, #794 et #800, nomme
 * en exemple `password=…` et `token: …` : masquée, elle ne se lirait plus dans les mots de la
 * personne.
 */
export function messageAuRegistre(text: string): string {
  return isFixedOutcome(text) ? text : maskSecretsInText(text);
}

/**
 * Escouade (#232) : vrai quand l'aperçu des validations masquerait une partie de ces arguments, où
 * qu'elle soit : une valeur qui ressemble à un mot de passe, une clé ou un jeton, ou un champ nommé
 * comme tel. Ni la longueur, ni le nombre de champs, ni l'imbrication ne comptent ici : seul le
 * masquage. Une carte qui masquerait ne s'ouvre pas, car « Autoriser une fois » enverrait en clair
 * ce qu'elle cachait.
 *
 * Escouade (#483) : il lit le même repérage que le masque (`repere-secret.ts`). Un nom connu qui ne
 * nomme pas de secret (`max_tokens`, `next_page_token`, `passengers`, `bypass`) et une valeur qui
 * n'en porte pas (`Bearer $API_TOKEN`, `password = getpass.getpass()`) ne le rendent plus vrai.
 */
export function hidesSecret(args: unknown): boolean {
  return !isDeepStrictEqual(approvalPreview(args, 0, MASK_ONLY), args);
}

/**
 * Escouade (#485, suite de #232) : vrai quand la carte d'un envoi reconnu montre ces arguments tels
 * quels. C'est l'aperçu que `publicApproval` (service.ts) lui donne, {@link WHOLE_TEXT_LIMITS} : ses
 * textes y sont entiers, mais une liste ou un objet n'y montre que ses `APPROVAL_CARD_ENTRIES`
 * premiers éléments, et ce qui est imbriqué au-delà de `APPROVAL_CARD_DEPTH` niveaux y devient
 * « … » (`shared/approval-card-limits.ts`). Faux, la carte ne montrerait pas tout ce qui partirait
 * (un 21e destinataire, une mise en forme riche) : l'envoi est refusé avant elle (`CUT_ON_CARD`,
 * dans `plugins/plugin-store/calls.ts` et `computer/gateway.ts`), car « Autoriser une fois »
 * enverrait aussi ce qu'elle ne montrait pas.
 *
 * Un secret masqué rend aussi faux, mais il est refusé avant, sous son propre code
 * ({@link hidesSecret}, `SECRET_HIDDEN_ON_CARD`).
 *
 * Tous les champs comptent, l'étiquette de version d'une action Composio comprise (`VERSION_ARG`,
 * que le serveur ajoute) : la carte la montre comme les autres. Et la carte ne suit pas l'ordre de
 * l'appel : elle relit l'action en base, où `jsonb` range les clés par longueur. Une étiquette mise
 * à part ici pourrait y passer devant un champ du modèle, et le pousser hors de la carte (revue de
 * la PR 748).
 */
export function shownWholeOnSendCard(args: unknown): boolean {
  return isDeepStrictEqual(approvalPreview(args, 0, WHOLE_TEXT_LIMITS), args);
}
