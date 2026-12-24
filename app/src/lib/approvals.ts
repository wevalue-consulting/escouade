import { isAgendaEvent } from "@openbot/shared/agenda-event";
import type { ApprovalReasonId } from "@openbot/shared/approval-reasons";
import {
  GRIST_ADD,
  GRIST_UPDATE,
  type GristAddOutcome,
  type GristUpdateOutcome,
} from "@openbot/shared/grist-update";
import {
  type EventReceipt,
  MICROSOFT_EVENT,
} from "@openbot/shared/microsoft-event";
import {
  focusManager,
  onlineManager,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { sessionMutationOptions } from "@/lib/auth/session-mutation";
import { botLifecycleKeys } from "@/lib/bot-lifecycle/queries";
import { client, failureCode } from "@/lib/client";
import { t } from "@/lib/i18n";
import { isOnline, watchOnline } from "@/lib/online";
import { type MailReceipt, SEND_MAIL } from "@/lib/plugins/recu-courriel";
export type ApprovalDecision =
  | "allow_once"
  | "allow_conversation"
  | "allow_always"
  | "deny"
  | "handled";
export type RuleBehaviour = "allow" | "pre_approved" | "ask" | "hand_off";
/** The kinds of action OpenBot asks about by name, as server/src/approvals/types.ts lists them. */
export type ActionKind =
  | "deleting"
  | "sending"
  | "sharing"
  | "publishing"
  | "payments"
  | "credentials"
  | "security_settings";
/** What the admin lets members do about a kind: open, ask every time, or leave it to them. */
export type ActionKindPolicy = "open" | "ask" | "hand_off";
/**
 * One "Allow for this conversation": what it allows, and in which conversation. Drawn in that
 * conversation, with a way to turn it off.
 */
export type ConversationGrant = {
  id: string;
  threadId: string;
  botId: string;
  toolRef: string;
  effect: string;
  scope: string;
  account?: string;
  kind?: ActionKind;
  createdAt: string;
};
export type HostCommandPolicy = "ask" | "allow" | "never";
export type ApprovalRuleInput = {
  botId: string;
  toolRef: string;
  effect: string;
  scope: string;
  behaviour: RuleBehaviour;
};
export type ApprovalRuleRow = ApprovalRuleInput & {
  id: string;
  /** The one account at the app a saved rule is for, where the person holds several. */
  account?: string | null;
};
export const BEHAVIOUR_LABELS: Record<RuleBehaviour, string> = {
  allow: t("Agir sans demander", "Take action without asking"),
  pre_approved: t("Agir si c'est déjà autorisé", "Take action if pre-approved"),
  ask: t("Demander avant d'agir", "Ask before taking action"),
  hand_off: t("Vous laisser la main", "Hand off to you"),
};
/** #1904 : `ambiguous`, un autre agenda de la personne se lit pareil. */
export type AgendaName = { id: string; name: string; ambiguous?: true };
export type ApprovalInboxData = {
  enabled: boolean;
  /** #1175 : nombre de demandes historiques sans provenance vérifiable dans cette page. */
  gristHistoryUnavailableCount?: number;
  requests: {
    /** Marque locale, jusqu'à la prochaine lecture au premier plan. */
    gristSuspended?: true;
    id: string;
    status: string;
    createdAt: string;
    /** When the person (or a rule) decided it; null while it waits. */
    decidedAt?: string | null;
    consumedAt?: string | null;
    decision?: ApprovalDecision | null;
    result?: {
      error?: string;
      mail?: MailReceipt;
      draftSaved?: true;
      event?: EventReceipt;
      gristUpdate?: GristUpdateOutcome;
      gristAdd?: GristAddOutcome;
      gristAddedIds?: number[];
    } | null;
    action: {
      botId: string;
      toolRef: string;
      effect: string;
      scope: string;
      threadId: string;
      toolCallId?: string;
      args: unknown;
      target: unknown;
      notionDestination?: unknown;
      linksToDocs?: boolean;
      /** #1286. Adresse de la boîte vérifiée pour cette validation privée en attente. */
      mailSender?: string;
      /** Lien de consultation calculé par le serveur pour un parent déjà vérifié. */
      suiteDestinationUrl?: string;
      /** Instance Docs actuelle vérifiée par le serveur après création. */
      docsOrigin?: string;
      /** #1904 : les noms des agendas d'une écriture CalDAV, lus par le serveur (`withAgendaNames`). */
      agendaNames?: AgendaName[];
      /** Which of the person's accounts at the app, where they hold several. */
      account?: string;
      policy?: {
        behaviour: "allow" | "ask" | "hand_off" | "deny";
        source: string;
        reason: string;
        /**
         * Escouade (#255) : l'identifiant d'une raison fixe de la porte, que la carte écrit dans la
         * langue de l'interface (`@/lib/i18n/approval-reasons`). Absent : `reason` tel quel.
         */
        reasonId?: ApprovalReasonId;
        /** Escouade (#255) : ce qui suit la raison de l'identifiant, déjà en français. */
        reasonMore?: string;
        kind?: ActionKind;
        /**
         * Allow once and Deny only: no standing answer would take effect. The admin set this kind to
         * ask every time, or a stricter rule beats the person's own answers (Escouade, #132, #158,
         * #169).
         */
        closed?: boolean;
      };
    };
  }[];
  rules: ApprovalRuleRow[];
  teamRules: ApprovalRuleRow[];
  /** "Allow for this conversation" answers still in force, in every conversation. */
  conversationGrants?: ConversationGrant[];
  preferences?: {
    enabled: boolean;
    autoReview: boolean;
    hostCommands: HostCommandPolicy;
  };
  team?: {
    enforceAutoReview: boolean;
    customRulesEnabled: boolean;
    hostCommandsCap: HostCommandPolicy;
    /**
     * The kinds the admin set. A kind not named asks every time (Escouade, #177 :
     * `DEFAULT_ACTION_KIND_POLICY`).
     */
    actionKinds?: Partial<Record<ActionKind, ActionKindPolicy>>;
  };
  /** The member's command policy after the team cap. */
  hostCommands?: HostCommandPolicy;
  questions: {
    id: string;
    botId: string;
    /** The Bot whose conversation this belongs to: for a hand-off, the Bot that handed it on. */
    conversationBotId?: string;
    threadId: string;
    /** The conversation it was asked in, which is where it is answered. */
    channelId?: string;
    question: string;
    why?: string;
    /** The separate decisions inside the question, each answered on its own. */
    parts?: { header: string; question: string; options?: string[] }[];
    createdAt: string;
  }[];
};
// #1181 : une décision peut être refusée après un changement de service
// sur un autre écran. Retirer la carte avant de revérifier sa visibilité.
//
// #909 : sauf quand le registre d'audit n'a pas pu inscrire la décision. Le
// serveur vient alors de vérifier l'accès, et la demande attend toujours : la
// carte reste ouverte et le dit. Retirée puis remise, elle perdait ce message.
// La boîte est relue de même : un accès perdu depuis la retire.
export function recheckGristApproval(
  cache: QueryClient,
  id: string,
  error?: unknown,
) {
  const requests =
    cache.getQueryData<ApprovalInboxData>(approvalsKey)?.requests;
  if (
    !requests?.some(
      (request) =>
        request.id === id && !request.gristSuspended && isGristWrite(request),
    )
  )
    return;
  if (failureCode(error) !== "audit.write_failed")
    cache.setQueryData<ApprovalInboxData>(
      approvalsKey,
      (inbox) =>
        inbox && {
          ...inbox,
          requests: inbox.requests.filter((request) => request.id !== id),
        },
    );
  return cache.invalidateQueries({ queryKey: approvalsKey });
}

function isGristWrite({ action }: ApprovalInboxData["requests"][number]) {
  return action.toolRef === GRIST_ADD || action.toolRef === GRIST_UPDATE;
}

type ApprovalRequest = ApprovalInboxData["requests"][number];

function connected() {
  return isOnline() && onlineManager.isOnline();
}

function canReadGrist() {
  return connected() && focusManager.isFocused();
}

function suspendGrist(inbox: ApprovalInboxData) {
  return {
    ...inbox,
    requests: inbox.requests.map((request) =>
      isGristWrite(request)
        ? { ...request, gristSuspended: true as const }
        : request,
    ),
  };
}

const gristReadPeriod = new WeakMap<QueryClient, symbol>();

// #1190 : un seul abonnement pour le fil, les paramètres et le tableau.
// La réponse d'une lecture commencée avant le retour ne suffit pas, même
// si elle arrive après. Ne jamais annuler ni rejouer le POST de décision.
export function watchGristApprovals(cache: QueryClient) {
  const change = () => {
    const available = canReadGrist();
    if (available) gristReadPeriod.set(cache, Symbol());
    const inbox = cache.getQueryData<ApprovalInboxData>(approvalsKey);
    if (!inbox?.requests.some(isGristWrite)) return;
    // Le navigateur peut ne signaler que le retour au premier plan.
    cache.setQueryData(approvalsKey, suspendGrist(inbox));
    if (available)
      void cache.refetchQueries({
        queryKey: approvalsKey,
        exact: true,
        type: "active",
      });
  };
  if (!canReadGrist()) change();
  const connection = onlineManager.subscribe(change);
  const visibility = focusManager.subscribe(change);
  return () => {
    connection();
    visibility();
  };
}

export const approvalInboxOptions = () =>
  queryOptions({
    queryKey: ["approvals"],
    queryFn: async ({ client: cache, signal }): Promise<ApprovalInboxData> => {
      const read = async (): Promise<ApprovalInboxData> => {
        const response = await client("/api/approvals", {
          signal,
          fallback: t(
            "Vos validations n'ont pas pu être chargées.",
            "Your approvals could not be loaded.",
          ),
        });
        return response.json();
      };
      try {
        let period = gristReadPeriod.get(cache);
        let inbox = await read();
        // Une première lecture en vol ne révélait pas encore de carte Grist.
        // Si elle en apporte une après le retour, la relire au plus une fois.
        if (
          !signal.aborted &&
          canReadGrist() &&
          period !== gristReadPeriod.get(cache) &&
          inbox.requests.some(isGristWrite)
        ) {
          period = gristReadPeriod.get(cache);
          inbox = await read();
        }
        return canReadGrist() && period === gristReadPeriod.get(cache)
          ? inbox
          : suspendGrist(inbox);
      } catch (error) {
        // #1181 : après un échec, TanStack conserve la dernière réponse.
        // Le droit de relire ces cellules ne peut plus être vérifié. Les
        // retirer aussi pour les autres vues, sans toucher à une autre session.
        if (!signal.aborted)
          cache.setQueryData<ApprovalInboxData>(approvalsKey, (inbox) => {
            if (!inbox?.requests) return;
            const requests = inbox.requests.filter(
              (request) => !isGristWrite(request),
            );
            if (requests.length !== inbox.requests.length)
              return { ...inbox, requests };
          });
        throw error;
      }
    },
    refetchInterval: 10_000,
  });
/**
 * A request the person has decided and the server has not finished carrying on from.
 *
 * Decided (`approved` or `denied`) or started (`consumed`), the server runs the action, or tells the
 * Bot it was declined, and then picks the conversation up where it stopped, in a turn no browser
 * streams. It marks the request `completed` only once that turn has ended. So between the two, the
 * conversation is the Bot's: the same fact a run on the wire is for a turn started here.
 */
const CARRYING_ON = new Set(["approved", "denied", "consumed"]);

/**
 * How long after the decision a request still counts as the server carrying on.
 *
 * The server stops a turn it carries on at five minutes (`TURN_LIMITS.turnTimeoutMs` in
 * toolkit/limits.ts), and this allows twice that, as the routine sweep does for a run. A request
 * still not `completed` after it is one the resume loop is retrying or giving up on, not a turn this
 * conversation is in, and counting it would leave "Thinking" and Stop up, and messages parked behind
 * them, for good.
 */
const CARRY_ON_MS = 2 * 5 * 60_000;

/** Whether the server is carrying this conversation on after one of its approvals was decided. */
export function carryingOnAfterApproval(
  inbox: ApprovalInboxData | undefined,
  threadId: string,
  now = Date.now(),
): boolean {
  return (inbox?.requests ?? []).some(
    (request) =>
      request.action.threadId === threadId &&
      CARRYING_ON.has(request.status) &&
      now - Date.parse(request.decidedAt ?? request.createdAt) < CARRY_ON_MS,
  );
}

/**
 * #1151 : ce que Docs dit de l'accès d'un destinataire aux documents qu'un courriel cite, lu avec le
 * compte Docs de la personne à l'ouverture de la carte. « inconnu » ne bloque rien.
 */
export type AccesDocsDestinataire = {
  adresse: string;
  acces: "confirme" | "aucun" | "inconnu";
};
export type AccesDocsDeLaCarte = {
  destinataires: AccesDocsDestinataire[];
  /** Des documents ou des destinataires que la vérification n'a pas lus (au-delà des plafonds). */
  incomplet: boolean;
};
/** Sa propre racine : `["approvals"]`, que chaque décision invalide, relirait Docs à chaque fois. */
export const approvalDocsAccessKeys = {
  all: ["approval-docs-access"] as const,
  detail: (approvalId: string) => ["approval-docs-access", approvalId] as const,
};
export const approvalDocsAccessQueryOptions = (approvalId: string) =>
  queryOptions({
    queryKey: approvalDocsAccessKeys.detail(approvalId),
    queryFn: async ({ signal }): Promise<AccesDocsDeLaCarte> =>
      (
        await client(
          `/api/approvals/${encodeURIComponent(approvalId)}/acces-docs`,
          {
            signal,
            fallback: t(
              "L'accès des destinataires n'a pas pu être lu dans Docs.",
              "Recipients' access could not be read in Docs.",
            ),
          },
        )
      ).json(),
    // Relu au retour sur la page : les droits changent dans Docs.
    staleTime: 60_000,
  });

/** Whether a conversation asks before every step, by its thread. Its own root: see below. */
export const approvalThreadKeys = {
  all: ["approval-thread"] as const,
  detail: (threadId: string) => ["approval-thread", threadId] as const,
};
/**
 * Whether this conversation asks before every step, which a task's started from a check-in does, as
 * the server's gate decides it. Never stale: a conversation is a task's from the moment it exists,
 * or never. Kept apart from `["approvals"]`, which every decision invalidates.
 */
export const threadAsksEveryStepQueryOptions = (threadId: string) =>
  queryOptions({
    queryKey: approvalThreadKeys.detail(threadId),
    queryFn: (): Promise<boolean> =>
      client(
        `/api/approvals/threads/${encodeURIComponent(threadId)}`,
        "asksEveryStep",
        {
          fallback: t(
            "Les validations de cette conversation n'ont pas pu être vérifiées.",
            "This conversation's approvals could not be checked.",
          ),
        },
      ),
    staleTime: Number.POSITIVE_INFINITY,
  });
// #1257, #1259 : l'accord se donne en ligne, même pour un événement sans invités.
export function isMailOrEvent({ action }: ApprovalRequest) {
  return (
    action.toolRef === SEND_MAIL ||
    action.toolRef === MICROSOFT_EVENT ||
    isAgendaEvent(action.toolRef)
  );
}

// Au chargement hors ligne, TanStack peut encore se croire en ligne.
// Écouter aussi le navigateur pour ne pas manquer le retour du réseau.
function watchDecisionConnection(change: () => void) {
  const browser = watchOnline(change);
  const manager = onlineManager.subscribe(change);
  return () => {
    browser();
    manager();
  };
}

const ignoreConnection = () => () => {};
const alwaysOnline = () => true;

export function useDecisionPaused(request?: ApprovalRequest) {
  const watch = request?.status === "pending" && isMailOrEvent(request);
  return !useSyncExternalStore(
    watch ? watchDecisionConnection : ignoreConnection,
    watch ? connected : alwaysOnline,
    alwaysOnline,
  );
}

export function decisionBlockedOffline(request: ApprovalRequest) {
  return isMailOrEvent(request) && !connected();
}

// Ne jamais mettre un choix Grist, courriel ou agenda en file. Le contrôle
// dans la mutation couvre une coupure entre le clic et le départ du POST.
export function decisionNetwork(request?: ApprovalRequest) {
  return request && (isGristWrite(request) || isMailOrEvent(request))
    ? { networkMode: "always" as const, retry: false as const }
    : {};
}

export function decideApproval(
  cache: QueryClient,
  id: string,
  decision: ApprovalDecision,
  request?: ApprovalRequest,
) {
  if (request && isMailOrEvent(request)) {
    const current = cache
      .getQueryData<ApprovalInboxData>(approvalsKey)
      ?.requests.find((item) => item.id === id);
    if (
      request.id !== id ||
      current?.status !== "pending" ||
      current.action.toolRef !== request.action.toolRef ||
      !connected()
    )
      throw new Error(
        request.action.toolRef === MICROSOFT_EVENT ||
          isAgendaEvent(request.action.toolRef)
          ? t(
              "Vérifiez l'événement en ligne avant de confirmer.",
              "Review the event online before confirming.",
            )
          : t(
              "Vérifiez la demande de courriel en ligne avant de confirmer.",
              "Review the email request online before confirming.",
            ),
      );
  }
  if (request && isGristWrite(request)) {
    const current = cache
      .getQueryData<ApprovalInboxData>(approvalsKey)
      ?.requests.find((item) => item.id === id);
    if (
      !canReadGrist() ||
      !current ||
      current.gristSuspended ||
      current.status !== "pending" ||
      !isGristWrite(current)
    )
      throw new Error(
        t(
          "La demande Grist doit être vérifiée.",
          "The Grist request needs to be checked.",
        ),
      );
  }
  return client(`/api/approvals/${encodeURIComponent(id)}/decision`, {
    method: "POST",
    body: { decision },
    fallback: t(
      "Votre décision n'a pas pu être enregistrée.",
      "Your decision could not be saved.",
    ),
  });
}
export const revokeConversationGrant = (id: string) =>
  client(`/api/approvals/conversation-grants/${encodeURIComponent(id)}`, {
    method: "DELETE",
    fallback: t(
      "Impossible de désactiver cette autorisation. Réessayez.",
      "Couldn't turn that off. Try again.",
    ),
  });
export const revokeApprovalRule = (id: string) =>
  client(`/api/approvals/rules/${encodeURIComponent(id)}`, {
    method: "DELETE",
    fallback: t(
      "L'autorisation n'a pas pu être retirée.",
      "The permission could not be revoked.",
    ),
  });
export const setApprovalEnabled = (enabled: boolean) =>
  setApprovalPreferences({ enabled });
export const setApprovalPreferences = (input: {
  enabled?: boolean;
  autoReview?: boolean;
  hostCommands?: HostCommandPolicy;
}) =>
  client("/api/approvals/preferences", {
    method: "PATCH",
    body: input,
    fallback: t(
      "Votre préférence de validation n'a pas pu être enregistrée.",
      "Your approval preference could not be saved.",
    ),
  });
export const createApprovalRule = (input: ApprovalRuleInput) =>
  client("/api/approvals/rules", {
    method: "POST",
    body: input,
    fallback: t(
      "La règle n'a pas pu être enregistrée.",
      "The rule could not be saved.",
    ),
  });
export const setTeamApprovalSettings = (input: {
  enforceAutoReview?: boolean;
  customRulesEnabled?: boolean;
  hostCommandsCap?: HostCommandPolicy;
  actionKinds?: Partial<Record<ActionKind, ActionKindPolicy>>;
}) =>
  client("/api/approvals/team", {
    method: "PATCH",
    body: input,
    fallback: t(
      "Le paramètre de l'équipe n'a pas pu être enregistré.",
      "The team setting could not be saved.",
    ),
  });
export const createTeamApprovalRule = (input: ApprovalRuleInput) =>
  client("/api/approvals/team/rules", {
    method: "POST",
    body: input,
    fallback: t(
      "La règle de l'équipe n'a pas pu être enregistrée.",
      "The team rule could not be saved.",
    ),
  });
export const revokeTeamApprovalRule = (id: string) =>
  client(`/api/approvals/team/rules/${encodeURIComponent(id)}`, {
    method: "DELETE",
    fallback: t(
      "La règle de l'équipe n'a pas pu être supprimée.",
      "The team rule could not be removed.",
    ),
  });
/**
 * Answer a question a Bot asked. Given in the open conversation (`inConversation`), it may be that
 * conversation's to carry on: true means the question is closed and the conversation runs the answer
 * as its own next turn; false means the server resumes the run that asked.
 */
export const answerPersonQuestion = async (
  id: string,
  response: string,
  inConversation = false,
  queueMessageId?: string,
) =>
  (await client<boolean | undefined>(
    `/api/approvals/questions/${encodeURIComponent(id)}/respond`,
    "continueHere",
    {
      method: "POST",
      body: inConversation
        ? { response, inConversation, queueMessageId }
        : { response },
      fallback: t(
        "Votre réponse n'a pas pu être enregistrée.",
        "Your answer could not be saved.",
      ),
    },
  )) === true;
export const dismissPersonQuestion = (id: string) =>
  client(`/api/approvals/questions/${encodeURIComponent(id)}/dismiss`, {
    method: "POST",
    fallback: t(
      "Impossible d'écarter cette question.",
      "Couldn't dismiss that question.",
    ),
  });
export const updateApprovalRule = (
  id: string,
  input: Partial<ApprovalRuleInput>,
) =>
  client(`/api/approvals/rules/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: input,
    fallback: t(
      "La règle n'a pas pu être modifiée.",
      "The rule could not be changed.",
    ),
  });
export const updateTeamApprovalRule = (
  id: string,
  input: Partial<ApprovalRuleInput>,
) =>
  client(`/api/approvals/team/rules/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: input,
    fallback: t(
      "La règle de l'équipe n'a pas pu être modifiée.",
      "The team rule could not be changed.",
    ),
  });

/** The inbox's key, which every approval write invalidates: requests, rules and settings alike. */
export const approvalsKey = ["approvals"] as const;
const settle = (queryClient: QueryClient) => () =>
  queryClient.invalidateQueries({ queryKey: approvalsKey });

export const approvalPreferencesMutationOptions = (queryClient: QueryClient) =>
  sessionMutationOptions({
    mutationFn: setApprovalPreferences,
    onSettled: settle(queryClient),
  });
export const createApprovalRuleMutationOptions = (queryClient: QueryClient) =>
  sessionMutationOptions({
    mutationFn: createApprovalRule,
    onSettled: settle(queryClient),
  });
export const updateApprovalRuleMutationOptions = (queryClient: QueryClient) =>
  sessionMutationOptions({
    mutationFn: ({ id, behaviour }: { id: string; behaviour: RuleBehaviour }) =>
      updateApprovalRule(id, { behaviour }),
    onSettled: settle(queryClient),
  });
/** Turn off one "Allow for this conversation": the next such action there asks again. */
export const revokeConversationGrantMutationOptions = (
  queryClient: QueryClient,
) =>
  sessionMutationOptions({
    mutationFn: revokeConversationGrant,
    onSettled: settle(queryClient),
  });
export const revokeApprovalRuleMutationOptions = (queryClient: QueryClient) =>
  sessionMutationOptions({
    mutationFn: revokeApprovalRule,
    onSettled: settle(queryClient),
  });
export const teamApprovalSettingsMutationOptions = (queryClient: QueryClient) =>
  sessionMutationOptions({
    mutationFn: setTeamApprovalSettings,
    onSettled: settle(queryClient),
  });
export const createTeamApprovalRuleMutationOptions = (
  queryClient: QueryClient,
) =>
  sessionMutationOptions({
    mutationFn: createTeamApprovalRule,
    onSettled: settle(queryClient),
  });
export const updateTeamApprovalRuleMutationOptions = (
  queryClient: QueryClient,
) =>
  sessionMutationOptions({
    mutationFn: ({ id, behaviour }: { id: string; behaviour: RuleBehaviour }) =>
      updateTeamApprovalRule(id, { behaviour }),
    onSettled: settle(queryClient),
  });
export const revokeTeamApprovalRuleMutationOptions = (
  queryClient: QueryClient,
) =>
  sessionMutationOptions({
    mutationFn: revokeTeamApprovalRule,
    onSettled: settle(queryClient),
  });
/** Allow once, for this conversation or always, deny, or "I did it myself" on one waiting action. */
export const decideApprovalMutationOptions = (
  queryClient: QueryClient,
  onDecided?: (id: string, choice: ApprovalDecision) => void,
  request?: ApprovalRequest,
) => ({
  ...decisionNetwork(request),
  ...sessionMutationOptions({
    mutationFn: ({ id, choice }: { id: string; choice: ApprovalDecision }) =>
      decideApproval(queryClient, id, choice, request),
    onError: (error, { id }) => recheckGristApproval(queryClient, id, error),
    onSuccess: (_, { id, choice }) => {
      onDecided?.(id, choice);
      return settle(queryClient)();
    },
  }),
});
/** Answer a question a Bot asked mid-run; the run resumes with the answer. */
export const answerPersonQuestionMutationOptions = (queryClient: QueryClient) =>
  sessionMutationOptions({
    mutationFn: ({
      id,
      response,
      inConversation,
      queueMessageId,
      beforeRespond,
    }: {
      id: string;
      response: string;
      inConversation?: boolean;
      queueMessageId?: string;
      /** Lié à cet envoi, même quand TanStack le reprend après un nouveau rendu. */
      beforeRespond?: () => void;
    }) => {
      beforeRespond?.();
      return answerPersonQuestion(id, response, inConversation, queueMessageId);
    },
    /*
     * Answered is answered, whatever the turn that carries the answer comes to: the question's card
     * goes at once, and the badge that counted it is read again rather than on its next poll.
     */
    onSuccess: (_continueHere, { id }) => {
      queryClient.setQueryData<ApprovalInboxData>(approvalsKey, (inbox) =>
        inbox
          ? {
              ...inbox,
              questions: inbox.questions.filter(
                (question) => question.id !== id,
              ),
            }
          : inbox,
      );
      void queryClient.invalidateQueries({
        queryKey: botLifecycleKeys.attention,
      });
      return settle(queryClient)();
    },
  });

/** Put a question down unanswered. Everything is read again: a task waiting on it moves on too. */
export const dismissPersonQuestionMutationOptions = (
  queryClient: QueryClient,
) =>
  sessionMutationOptions({
    mutationFn: ({ id }: { id: string }) => dismissPersonQuestion(id),
    onSuccess: () => queryClient.invalidateQueries(),
  });

/**
 * Whether a rule's Bot field covers this Bot, matched the way the server matches it (`policy.ts`):
 * `*` is anything, and a `*` inside a value is any run of characters.
 */
export function ruleCoversBot(pattern: string, agentId: string): boolean {
  if (pattern === "*") return true;
  const source = pattern
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${source}$`, "s").test(agentId);
}
