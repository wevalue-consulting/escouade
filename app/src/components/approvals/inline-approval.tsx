import { AGENDA_INVITATION, isAgendaEvent } from "@openbot/shared/agenda-event";
import { APPROVAL_CARD_ENTRIES } from "@openbot/shared/approval-card-limits";
import {
  GRIST_ADD,
  GRIST_ADD_TOOL,
  GRIST_UPDATE,
  GRIST_UPDATE_TOOL,
} from "@openbot/shared/grist-update";
import {
  eventId,
  MICROSOFT_EVENT,
  outlookEventUrl,
} from "@openbot/shared/microsoft-event";
import { placesNotionPage } from "@openbot/shared/notion-approval";
import { offersStandingRule } from "@openbot/shared/standing-rule";
import { isMailDraft, ownApprovalTool } from "@openbot/shared/tool-name";
import { IconExternalLink } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { z } from "zod";
import {
  ApprovalBubble,
  focusApprovalChoice,
  useBubbleClaim,
} from "@/components/approvals/approval-bubble";
import { GristReview } from "@/components/approvals/grist-review";
import {
  AccesDocsDestinataires,
  ApprovalDetails,
  approvalDetailLines,
  DecisionPaused,
  docsAccessWarning,
  GristSuspended,
} from "@/components/approvals/waiting";
import { useArrivedLive } from "@/components/channels/arrivals-live";
import { outboxSession } from "@/components/channels/composer/offline-outbox";
import {
  RelireTranscription,
  TranscriptionsDuFil,
} from "@/components/channels/relire-transcription";
import { DecisionCard } from "@/components/decisions/decision-card";
import { useNewestDecision } from "@/components/decisions/newest-decision";
import type { Tone } from "@/components/gallery/frame";
import { approvalCardExplainedMutationOptions } from "@/lib/accueil/queries";
import {
  type ApprovalDecision,
  type ApprovalInboxData,
  approvalInboxOptions,
  decideApproval,
  decisionBlockedOffline,
  decisionNetwork,
  isMailOrEvent,
  recheckGristApproval,
  useDecisionPaused,
} from "@/lib/approvals";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { sessionMutationOptions } from "@/lib/auth/session-mutation";
import { useSessionView } from "@/lib/auth/session-watch";
import { useInSubject } from "@/lib/channels/sujet";
import { noteWatched } from "@/lib/computers/activity";
import { useEntrance } from "@/lib/entrance";
import { t } from "@/lib/i18n";
import { approvalReasonForPerson } from "@/lib/i18n/approval-reasons";
import {
  approvalDetails,
  approvalPhrase,
  withMailSender,
} from "@/lib/i18n/tool-words";
import { EASE_OUT } from "@/lib/motion";
import {
  mailWords,
  SEND_MAIL,
  SEND_MAIL_TOOL,
} from "@/lib/plugins/recu-courriel";
import { confirmationSuite, ecritureSuite } from "@/lib/plugins/recu-suite";
import { agendaRef, MICROSOFT_EVENT_TOOL } from "@/lib/plugins/tool-result";
import { focusArrival } from "@/lib/screen-focus";
import { userPreferencesQueryOptions } from "@/lib/settings/message-list";

/**
 * A pending approval, drawn in the conversation where the action it holds would have been.
 *
 * The same request as the Approvals page, read from the same owner-scoped inbox, so a decision made
 * in either place is the one decision. Once decided the server runs the action exactly once and
 * continues the conversation, and this gives the line back to the tool's own renderer.
 */
/**
 * What each answer does, as the row under it says it.
 *
 * Escouade (#85) : exporté pour la carte d'exemple de « Découvrir », qui dit chaque choix dans les
 * mêmes mots que la vraie carte (`components/onboarding/approval-card-step.tsx`).
 */
export const CHOICE_WORDS: Record<
  ApprovalDecision,
  { label: string; description: string; done: string; tone: Tone }
> = {
  allow_once: {
    label: t("Autoriser une fois", "Allow once"),
    description: t(
      "Le collègue IA le fait cette fois. La question vous sera reposée la prochaine fois.",
      "The Bot does it this time. You're asked again next time.",
    ),
    done: t("Autorisé une fois", "Allowed once"),
    tone: "positive",
  },
  allow_conversation: {
    label: t("Pour cette conversation", "Allow for this conversation"),
    description: t(
      "Le collègue IA le fait maintenant, puis à nouveau dans cette conversation sans demander.",
      "The Bot does it now, and again in this conversation without asking.",
    ),
    done: t(
      "Autorisé pour cette conversation",
      "Allowed for this conversation",
    ),
    tone: "positive",
  },
  allow_always: {
    label: t("Toujours ici", "Always allow here"),
    description: t(
      "Le collègue IA le fait maintenant, puis ici sans demander à l'avenir.",
      "The Bot does it now, and here without asking from now on.",
    ),
    done: t("Toujours autorisé", "Always allowed"),
    tone: "positive",
  },
  deny: {
    label: t("Refuser", "Deny"),
    description: t(
      "Le collègue IA ne le fait pas, et apprend que vous avez refusé.",
      "The Bot doesn't do it, and is told you said no.",
    ),
    done: t("Refusé", "Denied"),
    tone: "negative",
  },
  handled: {
    label: t("Je l'ai fait moi-même", "I did it myself"),
    description: t(
      "Vous l'avez fait : le collègue IA reprendra à partir de là.",
      "You've done it, so the Bot will carry on from there.",
    ),
    done: t("Fait par vous", "Done by you"),
    tone: "positive",
  },
};

/**
 * Escouade (#505, spec 15 §2, question 11) : les mêmes mots, sur une carte tirée d'un sujet. La
 * portée ne change pas, le fil, donc le sujet : « Pour ce sujet » le dit dans les mots de l'écran.
 * Un groupe, une tâche confiée, une consultation et la page des validations gardent « Pour cette
 * conversation ».
 */
export const SUBJECT_CHOICE_WORDS: typeof CHOICE_WORDS = {
  ...CHOICE_WORDS,
  allow_conversation: {
    label: t("Pour ce sujet", "Allow for this topic"),
    description: t(
      "Le collègue IA le fait maintenant, puis à nouveau dans ce sujet sans demander.",
      "The Bot does it now, and again in this topic without asking.",
    ),
    done: t("Autorisé pour ce sujet", "Allowed for this topic"),
    tone: "positive",
  },
};

// #1087 : après la décision, relire seulement l'aperçu conservé par le serveur,
// jamais l'appel brut du modèle (avant masquage et préparation du texte).
type ApprovalRequest = ApprovalInboxData["requests"][number];

// L'identifiant fourni par le modèle peut être réutilisé dans un autre fil ou une
// autre exécution. Le fil identifie ses appels et écarte les doublons avant tout affichage.
export type WorkbookWarning = "partial" | "unverified";
type ApprovalScope = {
  threadId: string;
  tools: ReadonlyMap<string, string>;
  workbookWarning?: WorkbookWarning;
};
export const ApprovalScopeContext = createContext<ApprovalScope | undefined>(
  undefined,
);

export function draftRef(name: string) {
  if (name === "mcp__messagerie__create_draft")
    return "messagerie/create_draft";
  if (name === "mcp__microsoft-365__create_draft")
    return "microsoft-365/create_draft";
}

/**
 * Escouade (#1917) : une réponse donnée retire la carte, et avec elle l'élément qui avait le focus. Il
 * retombait sur la page : une personne au clavier ou avec un lecteur d'écran perdait sa place. Il va à la
 * ligne du fil qui portait la carte, où l'étape prend sa suite, ou au volet qui la montre. Tab continue de
 * là, et les chiffres choisissent encore dans la carte suivante (`decision-card.tsx`). Si le focus était
 * déjà ailleurs, il y reste. Une carte hors du fil et d'un volet n'a pas de ligne : rien ne change.
 */
function keepPlaceInThread(card: HTMLElement | null) {
  if (!card?.contains(document.activeElement)) return;
  const place = card.closest<HTMLElement>(
    '[data-slot="message-scroller-item"], [data-slot="sheet-content"]',
  );
  if (place) focusArrival(place);
}

function forCall(
  requests: readonly ApprovalRequest[],
  scope: ApprovalScope | undefined,
  toolCallId: string | undefined,
) {
  if (!toolCallId || !scope?.threadId) return undefined;
  const name = scope.tools.get(toolCallId);
  if (!name) return undefined;
  const matches = requests.filter(
    ({ action }) =>
      action.threadId === scope.threadId && action.toolCallId === toolCallId,
  );
  if (name.startsWith("computer_"))
    return matches.length === 1 &&
      matches[0]?.action.toolRef === name &&
      matches[0].status === "pending"
      ? matches[0]
      : undefined;
  // Le partage privé d'un relais peut avoir sa propre demande sous l'appel du relais.
  // Les cartes relues après décision exigent un seul appel de l'outil précis.
  const suite = ecritureSuite(name);
  if (
    suite &&
    matches.length === 1 &&
    matches[0]?.status === "completed" &&
    matches[0].action.toolRef === suite
  )
    return matches[0];
  const ref =
    name === SEND_MAIL_TOOL ? SEND_MAIL : (agendaRef(name) ?? draftRef(name));
  if (ref)
    return matches.length === 1 &&
      matches[0]?.action.toolRef === ref &&
      matches[0].action.scope === ref.split("/")[0] &&
      matches[0].action.effect === "write"
      ? matches[0]
      : undefined;
  if (name === GRIST_UPDATE_TOOL || name === GRIST_ADD_TOOL)
    return matches.length === 1 &&
      matches[0]?.action.toolRef ===
        (name === GRIST_ADD_TOOL ? GRIST_ADD : GRIST_UPDATE) &&
      matches[0].action.scope === "grist" &&
      matches[0].action.effect === "write"
      ? matches[0]
      : undefined;
  if (name === MICROSOFT_EVENT_TOOL)
    return matches.length === 1 &&
      matches[0]?.action.toolRef === MICROSOFT_EVENT
      ? matches[0]
      : undefined;
  if (
    matches.some(
      ({ action }) =>
        action.toolRef === SEND_MAIL ||
        isMailDraft(action.toolRef) ||
        action.toolRef === MICROSOFT_EVENT ||
        isAgendaEvent(action.toolRef) ||
        action.toolRef === GRIST_UPDATE ||
        action.toolRef === GRIST_ADD,
    )
  )
    return undefined;
  const pending = matches.filter((request) => request.status === "pending");
  return pending.length === 1 ? pending[0] : undefined;
}

/**
 * #1599. Une demande retirée pendant qu'elle attendait la personne : une règle
 * enregistrée l'autorise désormais, la validation est désactivée, ou le
 * collègue IA consulté s'est arrêté (`withdrawPending`, côté serveur). Elle est
 * close sans décision ni exécution, avec la raison pour résultat : l'action n'a
 * pas eu lieu, avant comme après la reprise de la conversation.
 */
export function demandeRetiree({
  decision,
  status,
  consumedAt,
  result,
}: ApprovalRequest) {
  return (
    !decision &&
    !consumedAt &&
    !!result &&
    (status === "denied" || status === "completed")
  );
}

// #1309. Le fil et le bilan s'appuient sur le même reçu privé. Ni l'accord
// ni le résultat brut de l'outil ne prouvent l'enregistrement du brouillon.
export function draftReceipt(request: ApprovalRequest): {
  outcome:
    | "pending"
    | "awaiting"
    | "handled"
    | "declined"
    | "withdrawn"
    | "saved"
    | "uncertain";
  label: string;
  detail?: string;
  docsWarning?: boolean;
} {
  const { status, decision, consumedAt, result } = request;
  if (status === "pending" && !decision && !consumedAt && !result)
    return {
      outcome: "pending",
      label: t("En attente de validation", "Awaiting approval"),
    };
  if (decision === "handled")
    return {
      outcome: "handled",
      label: t(
        "Vous avez traité le brouillon vous-même",
        "You handled the draft yourself",
      ),
    };
  if (
    decision === "deny" &&
    !consumedAt &&
    !result?.draftSaved &&
    (status === "denied" || status === "completed")
  )
    return {
      outcome: "declined",
      label: t("Brouillon refusé", "Draft declined"),
    };
  if (demandeRetiree(request))
    return {
      outcome: "withdrawn",
      label: t(
        "Brouillon retiré, non enregistré",
        "Draft withdrawn, not saved",
      ),
      detail: t(
        "La demande a été retirée avant votre validation.",
        "The request was withdrawn before your approval.",
      ),
    };
  const allowed =
    decision === "allow_once" ||
    decision === "allow_always" ||
    decision === "allow_conversation";
  // Le résultat peut déjà être en base pendant la reprise du fil. Le reçu
  // privé n'est publié qu'à la clôture de la demande.
  if (
    allowed &&
    ((status === "approved" && !result) ||
      (status === "consumed" && result?.error === undefined))
  )
    return {
      outcome: "awaiting",
      label: t("En attente du résultat", "Awaiting result"),
    };
  // #1151. Une ancienne carte peut conserver le rappel du lien sans reçu.
  const completed =
    allowed &&
    status === "completed" &&
    !!consumedAt &&
    !!result &&
    result.error === undefined;
  const docsWarning = completed && request.action.linksToDocs === true;
  if (completed && result.draftSaved === true)
    return {
      outcome: "saved",
      label: t("Brouillon enregistré", "Draft saved"),
      detail: t(
        "Cette étape n'a envoyé aucun courriel.",
        "No email was sent in this step.",
      ),
      docsWarning,
    };
  return {
    outcome: "uncertain",
    label: t("Brouillon à vérifier", "Check draft"),
    detail: t(
      "Consultez le dossier Brouillons avant de réessayer.",
      "Check your Drafts folder before trying again.",
    ),
    docsWarning,
  };
}

function DraftReview({ request }: { request: ApprovalRequest }) {
  const { label, detail, docsWarning } = draftReceipt(request);
  return (
    <div className="my-1.5 space-y-1 text-sm">
      <p className="font-medium">{label}</p>
      {detail ? <p>{detail}</p> : null}
      {docsWarning ? (
        <>
          <p role="note" className="font-medium">
            {docsAccessWarning()}
          </p>
          <AccesDocsDestinataires approvalId={request.id} brouillonEnregistre />
        </>
      ) : null}
    </div>
  );
}

export function mailReceipt(request: ApprovalRequest) {
  // Avant consommation, seul un refus explicitement attesté par le serveur fait foi.
  const refusedBeforeSend =
    request.status === "completed" &&
    request.result?.mail?.outcome === "not_sent";
  return request.decision === "allow_once" &&
    (request.status === "consumed" || request.status === "completed") &&
    (request.consumedAt || refusedBeforeSend)
    ? request.result?.mail
    : undefined;
}

// #1241. Seule la boîte de validations de la personne fournit les adresses
// vérifiées. Ne jamais interpréter les arguments ou le résultat brut du fil.
function MailReview({ request }: { request: ApprovalRequest }) {
  if (request.decision === "deny")
    return (
      <p className="my-1.5 text-sm">
        {t(
          "Vous avez refusé l'envoi du courriel.",
          "You declined to send the email.",
        )}
      </p>
    );
  // #1571. « Je l'ai fait moi-même » : aucun reçu d'envoi n'existe, et il
  // n'y a rien d'incertain. Le collègue IA n'a rien envoyé.
  if (request.decision === "handled")
    return (
      <div className="my-1.5 space-y-1 text-sm">
        <p className="font-medium">
          {t(
            "Vous avez traité le courriel vous-même",
            "You handled the email yourself",
          )}
        </p>
        <p>
          {t(
            "Le collègue IA n'a envoyé aucun courriel.",
            "The AI colleague sent no email.",
          )}
        </p>
      </div>
    );
  // #1599. Retirée avant toute décision : rien n'est parti, rien d'incertain.
  if (demandeRetiree(request))
    return (
      <p className="my-1.5 text-sm">
        {t(
          "Demande retirée : le courriel n'a pas été envoyé.",
          "Request withdrawn: the email was not sent.",
        )}
      </p>
    );
  if (
    request.decision === "allow_once" &&
    !request.result &&
    (request.status === "approved" || request.status === "consumed")
  )
    return (
      <p className="my-1.5 text-sm">
        {t(
          "Envoi autorisé, en attente du résultat. Ne renvoyez pas le message.",
          "Send approved, awaiting the result. Do not resend the message.",
        )}
      </p>
    );
  const receipt = mailReceipt(request);
  const { label, detail } = mailWords(receipt?.outcome);
  const { args } = request.action;
  const subject =
    (receipt?.outcome === "accepted" || receipt?.outcome === "partial") &&
    receipt.accepted.length > 0 &&
    args &&
    typeof args === "object" &&
    "subject" in args &&
    typeof args.subject === "string" &&
    args.subject.trim()
      ? args.subject
      : null;
  return (
    <div className="my-1.5 space-y-1 text-sm [overflow-wrap:anywhere]">
      <p className="font-medium">{label}</p>
      <p>{detail}</p>
      {subject ? (
        <p>
          <span className="font-medium">
            {t("Objet approuvé", "Approved subject")}
          </span>{" "}
          · <bdi className="whitespace-pre-wrap">{subject}</bdi>
        </p>
      ) : null}
      {receipt &&
      (receipt.outcome === "accepted" || receipt.outcome === "partial") ? (
        <p>
          <span className="font-medium">
            {t("Adresses acceptées", "Accepted addresses")}
          </span>{" "}
          · {receipt.accepted.join(", ")}
        </p>
      ) : null}
      {receipt &&
      (receipt.outcome === "rejected" || receipt.outcome === "partial") ? (
        <p>
          <span className="font-medium">
            {t("Adresses refusées", "Rejected addresses")}
          </span>{" "}
          · {receipt.rejected.join(", ")}
        </p>
      ) : null}
      {receipt?.outcome === "partial" ? (
        <p>
          {t(
            "Vérifiez les adresses refusées avant de renvoyer le courriel à ces seules personnes.",
            "Check the rejected addresses before resending only to those people.",
          )}
        </p>
      ) : null}
    </div>
  );
}

// #1331. Trois états seulement pour l'agenda CalDAV : en attente, refusé,
// autorisé. Ni l'accord, ni le résultat brut de l'outil, ni le texte du
// collègue ne confirment l'inscription ou la remise d'une invitation.
export function agendaDecision({
  action,
  decision,
  status,
  consumedAt,
  result,
}: ApprovalRequest) {
  if (
    !isAgendaEvent(action.toolRef) ||
    action.scope !== "agenda" ||
    action.effect !== "write"
  )
    return null;
  const invitation = action.toolRef === AGENDA_INVITATION;
  if (status === "pending" && !decision && !consumedAt && !result)
    return invitation
      ? t("Invitation en attente de validation", "Invitation awaiting approval")
      : t("Rappel en attente de validation", "Reminder awaiting approval");
  if (
    decision === "deny" &&
    !consumedAt &&
    (status === "denied" || status === "completed")
  )
    return invitation
      ? t("Invitation refusée", "Invitation declined")
      : t("Rappel refusé", "Reminder declined");
  if (
    decision === "allow_once" &&
    (status === "approved" || status === "consumed" || status === "completed")
  )
    return invitation
      ? t(
          "Invitation autorisée · À vérifier dans l'agenda",
          "Invitation approved · Check your calendar",
        )
      : t(
          "Rappel autorisé · À vérifier dans l'agenda",
          "Reminder approved · Check your calendar",
        );
  return null;
}

function reviewedEvent(request: ApprovalRequest) {
  if (isAgendaEvent(request.action.toolRef))
    return request.status !== "pending" && Boolean(agendaDecision(request));
  return (
    request.action.toolRef === MICROSOFT_EVENT &&
    (request.status === "completed" || !!eventReceipt(request).created)
  );
}

// #1266. La décision appartient à la validation privée retrouvée par forCall.
// Elle ne prouve ni la création dans Outlook ni la remise d'une invitation.
export function eventDecision({
  action,
  decision,
  consumedAt,
  result,
}: ApprovalRequest) {
  if (
    action.scope !== "microsoft-365" ||
    action.effect !== "write" ||
    !action.args ||
    typeof action.args !== "object" ||
    !("attendees" in action.args)
  )
    return null;
  const { attendees } = action.args;
  const guests = typeof attendees === "string" ? [attendees] : attendees;
  if (
    !Array.isArray(guests) ||
    guests.some((g) => typeof g !== "string" || !g.trim())
  )
    return null;
  if (decision === "deny" && !consumedAt)
    return guests.length
      ? t("Invitation refusée", "Invitation declined")
      : t("Création sans invité refusée", "Event without guests declined");
  if (decision === "allow_once" && consumedAt && result && !result.error)
    return guests.length
      ? t("Invitation autorisée", "Invitation approved")
      : t("Création sans invité autorisée", "Event without guests approved");
  return null;
}

export function eventReceipt(request: ApprovalRequest) {
  // #1270. Le texte du collègue et le résultat brut ne sont pas un reçu.
  // #1326. Le serveur enregistre le reçu avant de terminer la réponse du collègue.
  const attempted =
    (request.status === "consumed" || request.status === "completed") &&
    request.action.scope === "microsoft-365" &&
    request.action.effect === "write" &&
    request.decision === "allow_once" &&
    request.consumedAt;
  const receipt =
    attempted && request.result?.error === undefined
      ? request.result?.event
      : undefined;
  const href = outlookEventUrl(receipt);
  const created = href || (receipt?.host === undefined && eventId(receipt?.id));
  return { attempted, href, created };
}

function EventReview({ request }: { request: ApprovalRequest }) {
  const tabHint = useId();
  if (!useSessionView()) return null;
  const agenda = isAgendaEvent(request.action.toolRef);
  const decision = agenda ? agendaDecision(request) : eventDecision(request);
  // #1331. CalDAV n'a pas de reçu privé : après un accord, seul l'agenda dit
  // si l'entrée existe. Le rappeler avant tout nouvel essai.
  const { attempted, href, created } = agenda
    ? {
        attempted:
          request.decision === "allow_once" &&
          Boolean(request.consumedAt) &&
          (request.status === "consumed" || request.status === "completed"),
        href: undefined,
        created: false,
      }
    : eventReceipt(request);
  return (
    <div className="my-1.5 min-w-0 text-sm">
      {created ? (
        <p className="flex flex-wrap items-center gap-x-2">
          <span className="font-medium">
            {t("Événement créé.", "Event created.")}
          </span>
          {href ? (
            <>
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                aria-describedby={tabHint}
                className="inline-flex min-h-9 items-center gap-1 text-link underline underline-offset-4"
              >
                {t("Ouvrir dans Outlook", "Open in Outlook")}
                <IconExternalLink
                  aria-hidden="true"
                  className="size-4 shrink-0"
                />
              </a>
              <span id={tabHint} className="sr-only">
                {t("Nouvel onglet", "New tab")}
              </span>
            </>
          ) : null}
        </p>
      ) : attempted ? (
        <p>
          {t(
            "Vérifiez votre agenda avant de réessayer.",
            "Check your calendar before trying again.",
          )}
        </p>
      ) : null}
      <details>
        <summary className="cursor-pointer">
          {decision ? (
            <>
              <span className="font-medium">{decision}</span> ·{" "}
              {t("Relire", "Review")}
            </>
          ) : (
            t("Relire l'événement proposé", "Review the proposed event")
          )}
        </summary>
        <ApprovalDetails
          args={request.action.args}
          subject={approvalPhrase(request.action)}
          toolRef={request.action.toolRef}
          className="mt-1"
        />
      </details>
    </div>
  );
}

const creationDocs = "lasuite-docs/create_document";

// #1052. Le connecteur vérifie déjà les heures avant la validation. Ne
// comparer qu'un aperçu complet, avec un décalage connu et des invités
// explicites. Une carte sans invité peut encore comporter un texte coupé.
const horaire = z.iso
  .datetime({ offset: true })
  .refine(
    (valeur) =>
      !valeur.startsWith("0000-") &&
      !valeur.endsWith("-00:00") &&
      new Date(valeur).getUTCMilliseconds() === 0,
  );
const texteEntier = z
  .string()
  .max(2_000)
  .refine(
    // À la coupure de l'aperçu, le serveur ajoute une ellipse et peut
    // avoir écarté la moitié d'une paire UTF-16 en fin de texte.
    (valeur) =>
      !valeur.includes("[private value]") &&
      !(valeur.length >= 1_999 && valeur.endsWith("…")),
  );
const evenement = z
  .strictObject({
    subject: texteEntier.refine((valeur) => Boolean(valeur.trim())),
    attendees: z.union([
      z.email(),
      z.array(z.email()).max(APPROVAL_CARD_ENTRIES - 1),
    ]),
    start: horaire,
    end: horaire,
    location: texteEntier.optional(),
    teams: z.boolean().optional(),
    body: texteEntier.optional(),
  })
  .refine(({ start, end }) => Date.parse(end) > Date.parse(start));

// #1331. Le connecteur CalDAV vérifie la carte avant validation (#1051).
// Un rappel n'a jamais d'invités, une invitation en a au moins un. Au
// plafond de la carte, comme pour Outlook, une adresse peut manquer.
const champRequis = texteEntier.refine((valeur) => Boolean(valeur.trim()));
const rappel = z.strictObject({
  calendar: champRequis,
  title: champRequis,
  start: horaire,
  end: horaire,
  location: texteEntier.optional(),
  description: texteEntier.optional(),
  overlapAccepted: z.boolean().optional(),
  // #1330 : les agendas en disponibilités seules où le chevauchement a aussi
  // été cherché. Vingt au plus côté serveur.
  checkCalendars: z.array(champRequis).max(20).optional(),
});
const invitation = rappel.extend({
  attendees: z
    .array(z.email())
    .min(1)
    .max(APPROVAL_CARD_ENTRIES - 1),
});

// #1052, #1297. Seule la boîte de validations fournit le texte à comparer.
// Les arguments de l'appel du modèle ne font pas foi.
function texteAComparer(action: ApprovalRequest["action"]) {
  const { args, toolRef } = action;
  if (!args || typeof args !== "object" || Array.isArray(args)) return null;
  if (isAgendaEvent(toolRef)) {
    if (action.scope !== "agenda" || action.effect !== "write") return null;
    const invite = toolRef === AGENDA_INVITATION;
    const carte = (invite ? invitation : rappel).safeParse(args);
    if (
      !carte.success ||
      Date.parse(carte.data.end) <= Date.parse(carte.data.start)
    )
      return null;
    // Comme pour Outlook, l'absence d'invités se lit en toutes lettres.
    return {
      titreEvenement: invite
        ? t("Invitation à créer dans l'agenda", "Invitation to create")
        : t(
            "Rappel personnel à inscrire dans l'agenda",
            "Personal reminder to add",
          ),
      evenement: approvalDetails(
        "attendees" in carte.data
          ? carte.data
          : { ...carte.data, attendees: t("Aucun", "None") },
        toolRef,
      ),
    };
  }
  if (toolRef === MICROSOFT_EVENT) {
    if (action.scope !== "microsoft-365" || action.effect !== "write")
      return null;
    const carte = evenement.safeParse(args);
    if (!carte.success) return null;
    const { attendees } = carte.data;
    return {
      titreEvenement: t(
        "Événement à créer dans Outlook",
        "Event to create in Outlook",
      ),
      evenement: approvalDetails(
        {
          ...carte.data,
          attendees: attendees.length ? attendees : t("Aucun", "None"),
        },
        toolRef,
      ),
    };
  }
  const champs = new Map(Object.entries(args));
  if (toolRef === creationDocs) {
    // Le serveur fournit ce lien uniquement après vérification du parent.
    const parent = champs.get("parentId");
    const url = action.suiteDestinationUrl;
    const cles = ["parentTitle", "parentAccess", "title", "content"];
    // #1413 : la vérification partielle d'un homonyme, seule ligne facultative.
    const verification = champs.get("titleCheck");
    if (
      action.scope !== "lasuite-docs" ||
      action.effect !== "write" ||
      typeof parent !== "string" ||
      !parent.trim() ||
      typeof url !== "string" ||
      !/^https?:\/\//.test(url) ||
      !url.endsWith(`/${parent.trim().toLowerCase()}/`) ||
      (verification !== undefined &&
        (typeof verification !== "string" || !verification.trim())) ||
      champs.size !== cles.length + 1 + (verification === undefined ? 0 : 1) ||
      cles.some((cle) => {
        const valeur = champs.get(cle);
        return typeof valeur !== "string" || !valeur.trim();
      })
    )
      return null;
    return { document: approvalDetails(args, toolRef) };
  }
  const to = champs.get("to");
  const cc = champs.get("cc");
  // Les destinataires d'une réponse viennent du message d'origine.
  // Au plafond de la carte, une adresse ou un champ peut manquer.
  if (
    (toolRef === "microsoft-365/create_draft" &&
      champs.get("replyToMessageId") != null) ||
    champs.size >= APPROVAL_CARD_ENTRIES ||
    !Array.isArray(to) ||
    !to.length ||
    [to, cc].some(
      (v) =>
        v !== undefined &&
        (!Array.isArray(v) ||
          v.length >= APPROVAL_CARD_ENTRIES ||
          v.some((a) => typeof a !== "string" || !a.trim())),
    )
  )
    return null;
  const subject = champs.get("subject");
  const body = champs.get("body");
  // Le serveur vérifie l'envoi direct avant de présenter la carte. Un
  // brouillon, en revanche, peut n'afficher que le début de son texte.
  if (
    toolRef === SEND_MAIL &&
    (typeof subject !== "string" ||
      !subject.trim() ||
      typeof body !== "string" ||
      !body.trim() ||
      [...champs.keys()].some(
        (k) => !["to", "cc", "subject", "body"].includes(k),
      ))
  )
    return null;
  return {
    adresses: withMailSender(
      approvalDetails({ to, cc }, toolRef),
      toolRef,
      action.mailSender,
    ),
    envoi:
      toolRef === SEND_MAIL
        ? approvalDetails({ subject, body }, toolRef)
        : undefined,
  };
}

function ComparerDiffusion({ action }: { action: ApprovalRequest["action"] }) {
  const pieces = useContext(TranscriptionsDuFil)?.get(action.toolCallId ?? "");
  if (!pieces?.length) return null;
  const diffusion = texteAComparer(action);
  if (!diffusion) return null;
  return (
    <div className="space-y-1 px-4 pb-3 text-sm">
      <p>
        {diffusion.evenement
          ? t(
              "Comparer l'événement avec une transcription du fil",
              "Compare the event with a transcript in this conversation",
            )
          : diffusion.document
            ? t(
                "Comparer le document avec une transcription du fil",
                "Compare the document with a transcript in this conversation",
              )
            : t(
                "Comparer les destinataires avec une transcription du fil",
                "Compare recipients with a transcript in this conversation",
              )}
      </p>
      <div className="flex flex-wrap gap-2">
        {pieces.map(({ source, nom }, index) => (
          <RelireTranscription
            key={source.id}
            source={source}
            nom={
              pieces.some((p) => p.nom === nom && p.source.id !== source.id)
                ? `${nom} (${index + 1})`
                : nom
            }
            diffusion={diffusion}
          />
        ))}
      </div>
    </div>
  );
}

// Garder la place de la carte dans le fil : ses chiffres et Entrée ne
// doivent jamais passer à une demande plus ancienne pendant la coupure.
function PausedApprovalCard({ request }: { request: ApprovalRequest }) {
  useNewestDecision(useId(), true, {
    approval: true,
    createdAt: request.createdAt,
  });
  return <DecisionPaused request={request} />;
}

export function InlineApproval({
  approvalId,
  toolCallId,
  toolResult,
  fallback,
}: {
  /** Une demande explicitement choisie dans la liste d'attente, hors du fil. */
  approvalId?: string;
  toolCallId?: string;
  toolResult?: string;
  fallback:
    | ReactNode
    | ((confirmation: ReturnType<typeof confirmationSuite>) => ReactNode);
}) {
  const cache = useQueryClient();
  const inbox = useQuery(approvalInboxOptions());
  const reduceMotion = useReducedMotion();
  // Escouade (#505) : « Pour ce sujet » sous l'écran d'un sujet, « Pour cette conversation » ailleurs.
  const words = useInSubject() ? SUBJECT_CHOICE_WORDS : CHOICE_WORDS;
  /*
   * Escouade (#84, spec 03 §4) : la bulle de la première carte, tant que `approvalCardExplained` est
   * faux. Elle passe à vrai quand la personne ferme la bulle ou répond à une carte ; une bulle perdue
   * par un rechargement, sans réponse, se remontre.
   */
  const { data: user } = useQuery(currentUserQueryOptions());
  const preferences = useQuery(userPreferencesQueryOptions(user?.id));
  const explained = useMutation(
    approvalCardExplainedMutationOptions(cache, user?.id),
  );
  const notYetExplained = preferences.data?.approvalCardExplained === false;
  const [bubbleClosed, setBubbleClosed] = useState(false);
  const bubbleId = useId();
  const section = useRef<HTMLElement>(null);
  /*
   * The answer given here: the card folds into it at once, and then, when the inbox says the request
   * is no longer pending, folds away and gives the line back to the tool's own renderer, which says
   * what came of it.
   */
  // Le choix peut précéder la déconnexion et sa confirmation arriver
  // pendant le départ, après un nouveau rendu de la même carte.
  const [session] = useState(outboxSession);
  const scope = useContext(ApprovalScopeContext);
  const workbookNoteId = useId();
  const resolveRequest = (requests: readonly ApprovalRequest[]) =>
    approvalId
      ? requests.find(
          (candidate) =>
            candidate.id === approvalId && candidate.status === "pending",
        )
      : forCall(requests, scope, toolCallId);
  const request = resolveRequest(inbox.data?.requests ?? []);
  const pendingId = request?.status === "pending" ? request.id : undefined;
  // Le retrait de la radio ou du bouton rendrait le focus au document,
  // donc les chiffres à une autre carte plus récente. Le garder sur cette
  // demande à la coupure et au retour, sans le reprendre à une autre cible.
  const focusedRequest = useRef<string | undefined>(undefined);
  const preserveFocus = useCallback(
    (node: HTMLElement | null) => {
      if (!node) {
        focusedRequest.current = section.current?.contains(
          document.activeElement,
        )
          ? pendingId
          : undefined;
      } else if (
        pendingId &&
        focusedRequest.current === pendingId &&
        document.activeElement === document.body
      ) {
        // Une section toujours focalisable capterait aussi le clic sur
        // le titre et bloquerait les raccourcis ordinaires de la carte.
        node.tabIndex = -1;
        node.addEventListener("blur", () => node.removeAttribute("tabindex"), {
          once: true,
        });
        node.focus({ preventScroll: true });
      }
      section.current = node;
    },
    [pendingId],
  );
  type Answer = { id: string; choice: ApprovalDecision };
  const [answer, setAnswer] = useState<Answer>();
  const answered = answer?.id === pendingId ? answer?.choice : undefined;
  const decision = useMutation({
    ...decisionNetwork(request),
    ...sessionMutationOptions({
      mutationFn: async ({ id, choice }: Answer) => {
        // La boîte peut déjà avoir changé avant que React n'actualise la carte.
        // Ne jamais appliquer le choix à une autre demande du même appel.
        const current = resolveRequest(
          cache.getQueryData(approvalInboxOptions().queryKey)?.requests ?? [],
        );
        if (
          !id ||
          answer?.id === id ||
          current?.id !== id ||
          current.status !== "pending"
        )
          return null;
        await decideApproval(cache, id, choice, current);
        return { toolCallId: current.action.toolCallId };
      },
      onError: (error, { id }) => recheckGristApproval(cache, id, error),
      onSuccess: (action, sent) => {
        if (!action) return;
        keepPlaceInThread(section.current);
        setAnswer(sent);
        if (notYetExplained) explained.mutate();
        // Answered here, so the step's entry in Activity says when, even on a page opened after it was asked.
        if (action.toolCallId) noteWatched(action.toolCallId);
        return cache.invalidateQueries({ queryKey: ["approvals"] });
      },
    }),
  });
  /*
   * Escouade (#536) : le ressort de la carte ne joue qu'à son arrivée en direct, comme un message
   * (`useArrivedLive`, décidé au premier rendu de la carte), et une seule fois, même si sa ligne
   * est déplacée. Seule sur sa ligne, la carte se monte avec elle : à l'ouverture de la conversation,
   * elle est de l'historique. Sous une ligne repliée, `PendingApprovals` ne la monte qu'une fois la
   * boîte des validations lue, parfois après l'ouverture (un rechargement) : c'est alors l'heure de
   * la demande qui dit si elle est de l'historique. Cela suppose que l'horloge du serveur et celle
   * du navigateur s'accordent, comme pour une dictée tardive.
   */
  const live = useArrivedLive(request?.createdAt);
  const { entered, onTransitionEnd } = useEntrance();
  const active = useSessionView();
  const pending = active && Boolean(pendingId) && !request?.gristSuspended;
  const paused =
    useDecisionPaused(request) &&
    pending &&
    !answered &&
    !(decision.isPending && decision.variables.id === pendingId);
  const handOff = request?.action.policy?.behaviour === "hand_off";
  const choices: ApprovalDecision[] = !request
    ? []
    : handOff
      ? ["handled", "deny"]
      : [
          "allow_once",
          ...(offersStandingRule(request.action)
            ? (["allow_conversation", "allow_always"] as ApprovalDecision[])
            : []),
          "deny",
        ];
  // In the words the step and Activity use for the same action: "Save a file todo.txt in share".
  const title = request ? approvalPhrase(request.action) : "";
  const options = choices.map((choice) => ({
    value: choice,
    label:
      handOff && choice === "deny"
        ? t("Ne pas le faire", "Don't do it")
        : words[choice].label,
    description: words[choice].description,
  }));
  const bubble = useBubbleClaim(
    bubbleId,
    pending && !paused && Boolean(request) && notYetExplained && !bubbleClosed,
  );
  /** Fermée par son bouton ou par Échap : déjà vue, et le focus revient à la carte. */
  const closeBubble = () => {
    if (session !== outboxSession()) return;
    setBubbleClosed(true);
    explained.mutate();
    focusApprovalChoice(section.current);
  };
  const closeRef = useRef(closeBubble);
  closeRef.current = closeBubble;
  useEffect(() => {
    if (!bubble) return;
    // Échap ferme la bulle quand le focus est dans la carte ou dans la bulle, nulle part ailleurs.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (!section.current?.contains(document.activeElement)) return;
      event.preventDefault();
      closeRef.current();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [bubble]);
  if (!active) return null;
  if (request?.gristSuspended) return <GristSuspended />;
  if (paused && request)
    return (
      <div ref={preserveFocus}>
        <PausedApprovalCard request={request} />
      </div>
    );
  // Seul forCall a vérifié la correspondance entre cet appel et la carte.
  const warnAboutWorkbook =
    !approvalId &&
    scope?.workbookWarning &&
    (request?.action.toolRef === GRIST_ADD ||
      request?.action.toolRef === GRIST_UPDATE);
  return (
    <>
      {/* Seule une vraie réponse garde la carte pendant son repli. Toute
          autre disparition ou substitution retire ses raccourcis aussitôt. */}
      <AnimatePresence key={pendingId ?? answer?.id} initial={false}>
        {pending && request ? (
          <motion.section
            aria-label={t(
              "En attente de votre validation",
              "Waiting for your approval",
            )}
            /*
             * Escouade (#536) : la carte qui arrive en direct vient au ressort (`.signature-spring`, par
             * `@starting-style`), l'un des trois moments en relief du mouvement « Signature ». Sur la
             * section elle-même, pour que son `overflow: hidden` ne la coupe pas pendant qu'elle
             * monte. Ses boutons répondent dès qu'elle paraît. Rien sous mouvement réduit.
             */
            className={live && !entered ? "signature-spring" : undefined}
            exit={{ height: 0, opacity: 0 }}
            key="approval"
            onTransitionEnd={onTransitionEnd}
            ref={isMailOrEvent(request) ? preserveFocus : section}
            style={{ overflow: "hidden" }}
            transition={{
              duration: reduceMotion ? 0 : 0.22,
              ease: EASE_OUT,
            }}
          >
            {bubble ? (
              <ApprovalBubble
                denyLabel={
                  options.find((option) => option.value === "deny")?.label ??
                  words.deny.label
                }
                id={bubbleId}
                onClose={closeBubble}
                options={options}
              />
            ) : null}
            <DecisionCard
              afterDetails={
                warnAboutWorkbook ? (
                  <p
                    role="note"
                    id={workbookNoteId}
                    className="px-4 pb-3 font-medium text-sm"
                  >
                    {scope.workbookWarning === "partial"
                      ? t(
                          "Un classeur de cette demande n'a été lu qu'en partie. Vérifiez les lignes avant d'autoriser.",
                          "A spreadsheet in this request was only partially read. Check the rows before approving.",
                        )
                      : t(
                          "Lecture du classeur non vérifiée. Comparez les lignes avec l'original avant d'autoriser.",
                          "Spreadsheet reading status unknown. Compare the rows with the original before approving.",
                        )}
                  </p>
                ) : toolCallId &&
                  !approvalId &&
                  (isMailDraft(request.action.toolRef) ||
                    request.action.toolRef === SEND_MAIL ||
                    ((request.action.toolRef === MICROSOFT_EVENT ||
                      isAgendaEvent(request.action.toolRef)) &&
                      !inbox.isError) ||
                    request.action.toolRef === creationDocs) &&
                  scope?.tools.get(toolCallId) ===
                    `mcp__${request.action.toolRef.replace("/", "__")}` ? (
                  <ComparerDiffusion key={request.id} action={request.action} />
                ) : null
              }
              answer={
                answered
                  ? {
                      label: words[answered].done,
                      tone: words[answered].tone,
                    }
                  : undefined
              }
              caption={
                (request.action.policy
                  ? approvalReasonForPerson(
                      request.action.policy,
                      request.action,
                    )
                  : undefined) ??
                (handOff
                  ? t("C'est à vous de le faire.", "This one is yours to do.")
                  : undefined)
              }
              createdAt={request.createdAt}
              describedBy={
                [bubble && bubbleId, warnAboutWorkbook && workbookNoteId]
                  .filter(Boolean)
                  .join(" ") || undefined
              }
              error={
                decision.variables?.id === request.id
                  ? decision.error?.message
                  : null
              }
              pickFirst={false}
              onSubmit={(value) => {
                if (
                  session !== outboxSession() ||
                  decisionBlockedOffline(request)
                )
                  return;
                decision.mutate({
                  id: request.id,
                  choice: value as ApprovalDecision,
                });
              }}
              // Escouade : une carte sans réponse permanente (fermée, celle d'une tâche, celle qui laisse
              // l'action à la personne) montre ce qui partira, pour que « Autoriser une fois » se
              // donne en l'ayant lu, ici et pas seulement dans la liste d'attente.
              // Escouade (#804) : de même toute carte d'une action d'un ordinateur, même quand elle
              // offre une réponse permanente (relecture automatique) : la
              // commande, l'adresse, le texte tapé ou le fichier, en entier, comme le serveur les
              // envoie (`cardLimitsOf`, même prédicat `ownApprovalTool`).
              // Escouade (#819) : l'adresse d'un lien suivi aussi, tirée de sa cible.
              {...(!offersStandingRule(request.action) ||
              isMailDraft(request.action.toolRef) ||
              placesNotionPage(request.action.toolRef) ||
              ownApprovalTool(request.action.toolRef)
                ? {
                    // Escouade (#823) : rien à montrer (un clic), pas de cadre ni de bloc vide.
                    children: approvalDetailLines({
                      args: request.action.args,
                      toolRef: request.action.toolRef,
                      destination: request.action.notionDestination,
                      target: request.action.target,
                      mailSender: request.action.mailSender,
                    }).length ? (
                      <ApprovalDetails
                        mailSender={request.action.mailSender}
                        suiteDestinationUrl={request.action.suiteDestinationUrl}
                        approvalId={request.id}
                        linksToDocs={request.action.linksToDocs}
                        destination={request.action.notionDestination}
                        args={request.action.args}
                        subject={title}
                        target={request.action.target}
                        toolRef={request.action.toolRef}
                      />
                    ) : undefined,
                  }
                : {})}
              options={options}
              submitting={
                decision.isPending && decision.variables.id === request.id
              }
              title={title.charAt(0).toUpperCase() + title.slice(1)}
            />
          </motion.section>
        ) : null}
      </AnimatePresence>
      {pending ? null : request?.action.toolRef === SEND_MAIL &&
        !inbox.isError ? (
        <MailReview request={request} />
      ) : request && isMailDraft(request.action.toolRef) && !inbox.isError ? (
        <DraftReview request={request} />
      ) : request?.action.toolRef === GRIST_UPDATE ||
        request?.action.toolRef === GRIST_ADD ? (
        <GristReview key={request.id} request={request} />
      ) : typeof fallback === "function" ? (
        fallback(
          active && !inbox.isError && request
            ? confirmationSuite(request, toolResult)
            : undefined,
        )
      ) : (
        fallback
      )}
      {request && !inbox.isError && reviewedEvent(request) ? (
        <EventReview key={request.id} request={request} />
      ) : null}
    </>
  );
}

/**
 * Every approval a conversation is waiting on, for a surface drawn over that conversation: the
 * Computer or the Bot's profile in a sheet on a narrow window covers the cards in the transcript, so
 * the sheet draws them too. The same card, from the same inbox, so answering either answers both.
 */
export function ConversationApprovals({ threadId }: { threadId: string }) {
  const inbox = useQuery(approvalInboxOptions());
  const waiting = (inbox.data?.requests ?? []).filter(
    ({ status, action }) =>
      status === "pending" && action.threadId === threadId && action.toolCallId,
  );
  if (!waiting.length) return null;
  // La boîte arrive par date décroissante. Inverser la copie filtrée
  // pour afficher la plus récente en bas, comme dans le fil.
  waiting.reverse();
  return (
    <div className="space-y-2">
      {waiting.map(({ id }) => (
        <InlineApproval key={id} approvalId={id} fallback={null} />
      ))}
    </div>
  );
}

/**
 * The pending approvals for a group of tool calls, for a transcript that draws those calls itself
 * rather than through each tool's renderer: the browser-activity group folds every click and field
 * into one collapsed line, so a card inside a step would never be seen. Drawn beside the group,
 * outside the fold, one card per waiting call. Draft and calendar cards remain visible too.
 */
export function PendingApprovals({
  toolCallIds,
}: {
  toolCallIds: readonly string[];
}) {
  const inbox = useQuery(approvalInboxOptions());
  const scope = useContext(ApprovalScopeContext);
  const active = useSessionView();
  const cards = toolCallIds.flatMap((id) => {
    const request = forCall(inbox.data?.requests ?? [], scope, id);
    if (!request) return [];
    if (isMailDraft(request.action.toolRef)) {
      const pending = request.status === "pending";
      if (!active || (!pending && inbox.isError)) return [];
      return [
        <div key={request.id} data-action-card={id}>
          {pending ? (
            <InlineApproval toolCallId={id} fallback={null} />
          ) : (
            <DraftReview request={request} />
          )}
        </div>,
      ];
    }
    if (
      (request.action.toolRef === MICROSOFT_EVENT ||
        isAgendaEvent(request.action.toolRef)) &&
      (request.status === "pending" ||
        (!inbox.isError && reviewedEvent(request)))
    )
      return [
        <div key={request.id} data-action-card={id}>
          {reviewedEvent(request) ? (
            <EventReview request={request} />
          ) : (
            <InlineApproval toolCallId={id} fallback={null} />
          )}
        </div>,
      ];
    return request.status === "pending"
      ? [<InlineApproval key={id} toolCallId={id} fallback={null} />]
      : [];
  });
  return cards.length ? <div className="mt-2 space-y-2">{cards}</div> : null;
}
