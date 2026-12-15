// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { isAgendaEvent } from "@openbot/shared/agenda-event";
import { MICROSOFT_EVENT } from "@openbot/shared/microsoft-event";
import { isMailDraft } from "@openbot/shared/tool-name";
import { useQuery } from "@tanstack/react-query";
import {
  agendaDecision,
  demandeRetiree,
  draftReceipt,
  draftRef,
  eventDecision,
  eventReceipt,
  mailReceipt,
} from "@/components/approvals/inline-approval";
import { type ApprovalInboxData, approvalInboxOptions } from "@/lib/approvals";
import { useSessionView } from "@/lib/auth/session-watch";
import { t } from "@/lib/i18n";
import {
  mailWords,
  SEND_MAIL,
  SEND_MAIL_TOOL,
} from "@/lib/plugins/recu-courriel";
import { ecritureSuite, recuSuite } from "@/lib/plugins/recu-suite";
import { agendaRef, MICROSOFT_EVENT_TOOL } from "@/lib/plugins/tool-result";
import type { ToolGroup } from "./tool-activity";

const FICHIERS = "lasuite-drive/upload_file";

type Request = ApprovalInboxData["requests"][number];
type Step = ToolGroup["steps"][number];

export function actionDuBilan(name: string) {
  if (name === SEND_MAIL_TOOL) return SEND_MAIL;
  if (name === MICROSOFT_EVENT_TOOL) return MICROSOFT_EVENT;
  // #1653. Le dépôt de la copie dans Fichiers est une action du parcours,
  // comme la création dans Docs : le bilan le nomme aussi.
  const suite = ecritureSuite(name);
  if (suite) return suite;
  return agendaRef(name) ?? draftRef(name);
}

// #1052. Ne transmettre au rendu que les mots du reçu, jamais les destinataires,
// le texte du document, les arguments du modèle ou une adresse de consultation.
function etat(
  request: Request,
  step: Step,
): { label: string; detail?: string } | undefined {
  const { action, decision, status, consumedAt, result } = request;
  // #1571. L'action laissée à la personne, qu'elle dit avoir faite : ni
  // « Envoi incertain » ni « À vérifier », le mot du bouton une fois choisi.
  // Le brouillon garde les siens (`draftReceipt`).
  if (decision === "handled" && !isMailDraft(action.toolRef))
    return { label: t("Fait par vous", "Done by you") };
  // #1599. Retirée avant toute décision, avant comme après la reprise : ni
  // « Envoi incertain » ni « À vérifier », et jamais absente du bilan. Le
  // brouillon a ses mots (`draftReceipt`).
  if (demandeRetiree(request) && !isMailDraft(action.toolRef))
    return action.toolRef === SEND_MAIL
      ? { label: t("Envoi retiré, non envoyé", "Send withdrawn, not sent") }
      : {
          label: t("Demande retirée, non faite", "Request withdrawn, not done"),
        };
  if (isAgendaEvent(action.toolRef)) {
    const label = agendaDecision(request);
    return label ? { label } : undefined;
  }
  if (isMailDraft(action.toolRef)) {
    const words = draftReceipt(request);
    if (words.outcome === "pending" || words.outcome === "awaiting")
      return { label: `${t("Brouillon", "Draft")} · ${words.label}` };
    return words;
  }
  const mail = action.toolRef === SEND_MAIL;
  if (status === "pending" && !decision && !consumedAt && !result)
    return { label: t("En attente de validation", "Awaiting approval") };
  if (
    decision === "deny" &&
    !consumedAt &&
    (status === "denied" || status === "completed")
  ) {
    if (mail) return { label: t("Envoi refusé", "Send declined") };
    if (action.toolRef === FICHIERS)
      return { label: t("Dépôt refusé", "Upload declined") };
    const refusal =
      action.toolRef === MICROSOFT_EVENT ? eventDecision(request) : null;
    return { label: refusal ?? t("Création refusée", "Creation declined") };
  }
  if (
    (status === "approved" || status === "consumed") &&
    !result &&
    (decision === "allow_once" ||
      decision === "allow_always" ||
      decision === "allow_conversation")
  )
    return { label: t("En attente du résultat", "Awaiting result") };
  if (mail && (status === "completed" || status === "consumed"))
    return mailWords(mailReceipt(request)?.outcome);
  if (action.toolRef === MICROSOFT_EVENT && eventReceipt(request).created)
    return { label: t("Événement créé", "Event created") };
  if (status !== "completed") return;
  const label = recuSuite(request, step.result);
  return { label: label || t("À vérifier", "Check the outcome") };
}

function serviceDuBilan(toolRef: string) {
  if (isAgendaEvent(toolRef)) return t("Agenda", "Calendar");
  switch (toolRef) {
    case SEND_MAIL:
    case "messagerie/create_draft":
      return t("Messagerie", "Mail");
    case "microsoft-365/create_draft":
      return "Microsoft 365";
    case MICROSOFT_EVENT:
      return t("Agenda Microsoft", "Microsoft Calendar");
    case FICHIERS:
      return t("Fichiers", "Files");
    default:
      return "Docs";
  }
}

export function retrouverCarte(view: HTMLElement | null, id: string) {
  if (!view) return;
  // La carte d'agenda (Outlook ou CalDAV) se trouve hors du groupe. Pendant la reprise après
  // décision, seule son étape peut être présente, dans le groupe replié.
  const card =
    Array.from(view.querySelectorAll<HTMLElement>("[data-action-card]")).find(
      (el) =>
        el.dataset.actionCard === id && !el.closest("[data-earlier-subject]"),
    ) ??
    Array.from(view.querySelectorAll<HTMLElement>("[data-action-step]")).find(
      (el) =>
        el.dataset.actionStep === id && !el.closest("[data-earlier-subject]"),
    );
  if (!card) return;
  const group = card.closest("details");
  if (group) group.open = true;
  const details =
    card.querySelector<HTMLDetailsElement>(":scope > div > details") ??
    card.querySelector<HTMLDetailsElement>(":scope > details");
  if (details) details.open = true;
  // Une cible permanente capterait les clics dans les validations et
  // empêcherait les raccourcis clavier réservés à la dernière demande.
  card.tabIndex = -1;
  card.addEventListener("blur", () => card.removeAttribute("tabindex"), {
    once: true,
  });
  card.focus({ preventScroll: true });
  card.scrollIntoView({ block: "start" });
}

export function BilanActions({
  panneauRef,
  onRead,
  threadId,
  steps,
  onJump,
}: {
  panneauRef?: React.Ref<HTMLDetailsElement> | undefined;
  onRead: () => void;
  threadId: string;
  steps: readonly { step: Step; index: number }[];
  onJump: (id: string, index: number) => void;
}) {
  const inbox = useQuery({ ...approvalInboxOptions(), enabled: false });
  if (!useSessionView() || inbox.isError || !inbox.data) return null;
  const demandes = new Map<string, Request | null>();
  for (const request of inbox.data.requests) {
    const { toolCallId, threadId: fil } = request.action;
    if (fil === threadId && toolCallId)
      demandes.set(toolCallId, demandes.has(toolCallId) ? null : request);
  }
  const lines = steps.flatMap(({ step, index }) => {
    const {
      id,
      function: { name },
    } = step.toolCall;
    const request = demandes.get(id);
    if (!request) return [];
    const { toolRef, scope, effect } = request.action;
    if (
      toolRef !== actionDuBilan(name) ||
      scope !== toolRef.split("/")[0] ||
      effect !== "write"
    )
      return [];
    const words = etat(request, step);
    if (!words) return [];
    return [
      <li key={id}>
        <button
          type="button"
          className="min-h-9 cursor-pointer text-left text-link underline underline-offset-4"
          onClick={() => onJump(id, index)}
        >
          {serviceDuBilan(toolRef)} · {words.label}
        </button>
        {words.detail ? (
          <p className="text-muted-foreground">{words.detail}</p>
        ) : null}
      </li>,
    ];
  });
  if (!lines.length) return null;
  return (
    <details ref={panneauRef} className="my-2 min-w-0 text-sm">
      <summary
        className="scroll-mt-2 cursor-pointer rounded-sm py-2 font-medium focus-visible:outline-2 focus-visible:outline-ring"
        onFocusCapture={onRead}
      >
        {t("Bilan des actions", "Action summary")} ({lines.length})
      </summary>
      <p className="text-muted-foreground">
        {t(
          "Sélectionnez une action pour retrouver sa carte. Seules les actions de ce fil associées à vos validations disponibles sont affichées.",
          "Select an action to return to its card. Only actions in this thread with an available approval record are shown.",
        )}
      </p>
      <ol className="space-y-1">{lines}</ol>
    </details>
  );
}
