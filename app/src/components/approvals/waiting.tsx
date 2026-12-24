import { isAgendaEvent } from "@openbot/shared/agenda-event";
import { MICROSOFT_EVENT } from "@openbot/shared/microsoft-event";
import { offersStandingRule } from "@openbot/shared/standing-rule";
import { isMailDraft } from "@openbot/shared/tool-name";
import {
  IconDots,
  IconExternalLink,
  IconHandStop,
  IconMessageQuestion,
  IconX,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  Fragment,
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { PageRows } from "@/components/layout/page-shell";
import { BoardRow } from "@/components/needs-you/board-row";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupText,
  InputGroupTextarea,
} from "@/components/ui/input-group";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import { useBotNames } from "@/lib/agents/bot-names";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  type AgendaName,
  type ApprovalDecision,
  type ApprovalInboxData,
  answerPersonQuestionMutationOptions,
  approvalDocsAccessQueryOptions,
  approvalInboxOptions,
  decideApprovalMutationOptions,
  decisionBlockedOffline,
  dismissPersonQuestionMutationOptions,
  useDecisionPaused,
} from "@/lib/approvals";
import { useConfirmedSession } from "@/lib/auth/session-watch";
import { t } from "@/lib/i18n";
import { approvalReasonForPerson } from "@/lib/i18n/approval-reasons";
import {
  approvalDetails,
  approvalPhrase,
  approvalWords,
  withAgendaNames,
  withMailSender,
} from "@/lib/i18n/tool-words";
import { relativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

export function DecisionPaused({ request }: { request: WaitingRequest }) {
  return (
    <p role="status" className="text-sm text-muted-foreground">
      {request.action.toolRef === MICROSOFT_EVENT ||
      isAgendaEvent(request.action.toolRef)
        ? t(
            "Hors ligne. Au retour du réseau, vérifiez votre agenda. Si votre décision est encore attendue, relisez l'événement et les éventuels invités avant de confirmer.",
            "You're offline. Check your calendar when you're back online. If a decision is still needed, review the event and any guests before confirming.",
          )
        : t(
            "Hors ligne. Au retour du réseau, vérifiez l'état de l'envoi. Si votre décision est encore attendue, relisez le courriel avant de confirmer.",
            "You're offline. Check the email status when you're back online. If a decision is still needed, review the email before confirming.",
          )}
    </p>
  );
}

export function GristSuspended() {
  return (
    <p role="status" className="text-sm text-muted-foreground">
      {t(
        "Demande Grist masquée jusqu'à la vérification de vos accès en ligne.",
        "Grist request hidden until your access can be checked online.",
      )}
    </p>
  );
}

type WaitingQuestion = ApprovalInboxData["questions"][number];
type WaitingRequest = ApprovalInboxData["requests"][number];

/**
 * What waits on the person in the approval inbox, for one Bot or for all of them: the questions its
 * Bots asked, and the actions waiting on a decision. A question asked during a hand-off belongs to
 * the Bot whose conversation it is.
 */
function useWaiting(agentId: string | undefined) {
  const session = useConfirmedSession();
  const inbox = useQuery({
    ...approvalInboxOptions(),
    enabled: session !== null,
  });
  if (session === null)
    return { session, error: null, questions: [], pending: [] };
  const ours = (botId: string) => agentId === undefined || botId === agentId;
  return {
    session,
    error: inbox.error,
    questions: (inbox.data?.questions ?? []).filter((question) =>
      ours(question.conversationBotId ?? question.botId),
    ),
    pending: (inbox.data?.requests ?? []).filter(
      (request) => request.status === "pending" && ours(request.action.botId),
    ),
  };
}

/** #1125 : deux clics ou Ctrl+Entrée peuvent précéder le rendu de isPending. */
function useQuestionAnswer(id: string, onSuccess?: () => void) {
  const [text, setText] = useState("");
  const answer = useMutation(answerPersonQuestionMutationOptions(queryClient));
  const pending = useRef(false);
  const ready = text.trim().length > 0 && !answer.isPending;
  const send = () => {
    if (!ready || pending.current) return;
    pending.current = true;
    answer.mutate(
      { id, response: text },
      {
        onSuccess: () => onSuccess?.(),
        onSettled: () => {
          pending.current = false;
        },
      },
    );
  };
  return { text, setText, answer, ready, send };
}

/** A question a Bot asked mid-run, answered on the row's own footer line. */
function QuestionRow({
  question,
  botName,
}: {
  question: WaitingQuestion;
  botName: string;
}) {
  const { text, setText, answer, ready, send } = useQuestionAnswer(question.id);
  return (
    <Item size="sm">
      <ItemMedia variant="icon">
        <IconMessageQuestion />
      </ItemMedia>
      <ItemContent>
        <ItemTitle className="line-clamp-none">
          {t(`${botName} demande :`, `${botName} asks:`)} {question.question}
        </ItemTitle>
        {question.why ? (
          <ItemDescription className="line-clamp-none">
            {question.why}
          </ItemDescription>
        ) : null}
      </ItemContent>
      {/* In from the edge by the icon and its gap, so the answer lines up with the question. */}
      <ItemFooter className="flex-col items-start pl-11">
        <Textarea
          aria-label={t("Votre réponse", "Your answer")}
          onChange={(event) => setText(event.target.value)}
          placeholder={t("Votre réponse", "Your answer")}
          value={text}
        />
        <Button disabled={!ready} onClick={send} size="sm">
          {t("Envoyer la réponse", "Send answer")}
        </Button>
        {answer.error ? (
          <p role="alert" className="text-sm text-destructive">
            {answer.error.message}
          </p>
        ) : null}
      </ItemFooter>
    </Item>
  );
}

export function docsAccessWarning() {
  return t(
    "Accès Docs non vérifié. Avant l'envoi, vérifiez que chaque destinataire, y compris en copie, peut ouvrir le lien.",
    "Docs access not verified. Before sending, check that every recipient, including anyone copied, can open the document.",
  );
}

function motAcces(acces: "confirme" | "aucun" | "inconnu") {
  return acces === "confirme"
    ? t("peut ouvrir le document dans Docs", "can open the document in Docs")
    : acces === "aucun"
      ? t("aucun accès dans Docs", "no access in Docs")
      : t("accès inconnu", "access unknown");
}

/**
 * #1151 : ce que Docs dit de l'accès de chaque destinataire aux documents que le courriel cite, lu
 * avec le compte Docs de la personne à l'ouverture de la carte. Rien pendant la lecture (pas
 * d'indicateur de chargement), rien quand il n'y a rien à vérifier. L'état est dit en mots, jamais
 * par une couleur seule ; une vraie liste, que les lecteurs d'écran comptent (Modern Web Guidance,
 * `accessibility`, « Lists »).
 */
export function AccesDocsDestinataires({
  approvalId,
  brouillonEnregistre = false,
}: {
  approvalId: string;
  /** Le brouillon est déjà enregistré : la décision qui reste est de l'envoyer ou non. */
  brouillonEnregistre?: boolean;
}) {
  const lu = useQuery(approvalDocsAccessQueryOptions(approvalId));
  if (lu.isPending) return null;
  if (lu.error)
    return (
      <p className="text-sm">
        {t(
          "L'accès des destinataires n'a pas pu être lu dans Docs. Vérifiez-le dans Docs.",
          "Recipients' access could not be read in Docs. Check it in Docs.",
        )}
      </p>
    );
  const { destinataires, incomplet } = lu.data;
  // Une réponse Outlook n'a aucune adresse à comparer : seule la mention « pas vérifiés » reste.
  if (!destinataires.length && !incomplet) return null;
  const sansAcces = destinataires.some(({ acces }) => acces === "aucun");
  return (
    <div className="space-y-1 text-sm">
      {destinataires.length > 0 && (
        <>
          <p>
            {t(
              "Accès dans Docs, lu à l'ouverture de la carte :",
              "Access in Docs, read when this card opened:",
            )}
          </p>
          <ul className="list-disc space-y-0.5 ps-5 [overflow-wrap:anywhere]">
            {destinataires.map(({ adresse, acces }) => (
              <li key={adresse}>
                <bdi>{adresse}</bdi>
                {t(" : ", ": ")}
                {motAcces(acces)}
              </li>
            ))}
          </ul>
        </>
      )}
      {incomplet && (
        <p>
          {destinataires.length
            ? t(
                "Certains destinataires ou documents n'ont pas été vérifiés. Vérifiez-les dans Docs.",
                "Some recipients or documents were not checked. Check them in Docs.",
              )
            : t(
                "Les destinataires n'ont pas été vérifiés. Vérifiez leur accès dans Docs.",
                "Recipients were not checked. Check their access in Docs.",
              )}
        </p>
      )}
      {sansAcces && (
        <p className="font-medium">
          {brouillonEnregistre
            ? t(
                "Sans accès dans Docs, un destinataire ne pourra pas ouvrir le lien. Partagez le document dans Docs avant d'envoyer le brouillon, ou retirez le lien.",
                "Without access in Docs, a recipient will not be able to open the link. Share the document in Docs before sending the draft, or remove the link.",
              )
            : t(
                "Sans accès dans Docs, un destinataire ne pourra pas ouvrir le lien. Refusez pour garder le document privé, ou partagez-le dans Docs avant de valider.",
                "Without access in Docs, a recipient will not be able to open the link. Decline to keep the document private, or share it in Docs before approving.",
              )}{" "}
          {t(
            "Une invitation envoyée depuis Docs ne compte qu'après la première connexion du destinataire à Docs.",
            "An invitation sent from Docs only counts once the recipient first signs in to Docs.",
          )}
        </p>
      )}
    </div>
  );
}

/**
 * Escouade (#823) : les lignes que montre le cadre de ce qui partira, l'expéditeur vérifié compris.
 * Vide quand l'action n'envoie rien que le titre n'ait déjà dit (un clic) : le cadre ne se dessine
 * pas, et la carte de la conversation ne lui garde pas de place (`InlineApproval`).
 */
export function approvalDetailLines({
  args,
  toolRef,
  destination,
  target,
  mailSender,
  agendaNames,
}: {
  args: unknown;
  toolRef: string;
  destination?: unknown;
  target?: unknown;
  mailSender?: string;
  agendaNames?: readonly AgendaName[];
}) {
  return withMailSender(
    approvalDetails(
      withAgendaNames(args, toolRef, agendaNames),
      toolRef,
      destination,
      target,
    ),
    toolRef,
    mailSender,
  );
}

/**
 * Escouade (#823) : vrai quand le cadre défile, mesuré à son dessin puis à chaque changement de sa
 * taille ou de celle de son contenu (une fenêtre plus étroite fait passer des lignes à la ligne).
 *
 * Sans mise en page à mesurer (un cadre de hauteur nulle : pas encore dessiné, ou caché), il compte
 * comme un cadre qui défile : un arrêt de trop gêne moins qu'un texte que le clavier ne peut pas
 * faire défiler. Un pixel de marge pour l'arrondi des hauteurs.
 */
function useScrolls() {
  const frame = useRef<HTMLElement>(null);
  const [scrolls, setScrolls] = useState(true);
  useLayoutEffect(() => {
    const element = frame.current;
    if (!element) return;
    const measure = () =>
      setScrolls(
        element.clientHeight === 0 ||
          element.scrollHeight > element.clientHeight + 1 ||
          element.scrollWidth > element.clientWidth + 1,
      );
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    for (const child of element.children) observer.observe(child);
    return () => observer.disconnect();
  }, []);
  return { frame, scrolls };
}

/** Escouade (#823) : ce que le nom d'un cadre reprend de son contenu, au plus. */
const EXTRAIT_DU_NOM = 60;

/**
 * Escouade (#823) : le nom d'un cadre de ce qui partira, propre à sa carte. Le titre dit l'action et
 * l'endroit, mais deux commandes ou deux frappes au même endroit ont le même titre : le début de ce
 * que montre le cadre (ses valeurs à la suite, espaces réduits, {@link EXTRAIT_DU_NOM} caractères au
 * plus) les distingue. Deux actions identiques gardent le même nom, comme leur carte.
 */
function nomDuCadre(
  base: { fr: string; en: string },
  subject: string,
  details: { value: string }[],
) {
  const texte = details
    .map(({ value }) => value)
    .join(" · ")
    .replace(/\s+/g, " ")
    .trim();
  const lettres = Array.from(texte);
  const extrait =
    lettres.length > EXTRAIT_DU_NOM
      ? `${lettres
          .slice(0, EXTRAIT_DU_NOM - 1)
          .join("")
          .trimEnd()}…`
      : texte;
  return extrait
    ? t(
        `${base.fr} : ${subject} (« ${extrait} »)`,
        `${base.en}: ${subject} (“${extrait}”)`,
      )
    : t(`${base.fr} : ${subject}`, `${base.en}: ${subject}`);
}

/**
 * What an approval would send, a labelled line each: "Text: hello". Nothing when it sends nothing
 * the title has not said already, as a click does: its ref and snapshot are handles for the model.
 *
 * Escouade (#804) : une commande, un texte tapé ou un fichier d'un ordinateur y arrive en entier, et
 * le cadre défile au-delà de sa hauteur. Il se fait défiler au clavier, Safari compris, qui ne donne
 * pas le focus à un cadre qui défile : une zone nommée, dans l'ordre de tabulation (Modern Web
 * Guidance, `form-factor-adaptation`, comme le tableau de `gallery/table.tsx`).
 *
 * Escouade (#819) : un lien suivi y montre l'adresse qu'il ouvrira, « URL », tirée de sa cible, en
 * entier et secret masqué comme le serveur l'envoie. Une adresse sans espace se coupe où il faut
 * (`break-words`, `overflow-wrap: break-word`, Modern Web Guidance, `typography`).
 *
 * Escouade (#823, suite de la PR 821) : la zone porte le nom de sa carte et le début de ce qu'elle
 * montre (« Ce qui serait envoyé : exécuter une commande sur workspace (« ls -la ») ») : une
 * conversation qui en montre plusieurs n'offre plus au lecteur d'écran dix zones du même nom. Le
 * titre seul ne suffit pas : deux commandes du même ordinateur ont le même (`nomDuCadre`). Elle n'entre dans l'ordre de tabulation que si elle défile
 * (`useScrolls`) : un clic ou une commande courte n'ajoute plus d'arrêt où il n'y a rien à faire
 * défiler (Modern Web Guidance, `accessibility`, « Use `tabindex` only when necessary »). Son anneau
 * de focus se dessine à l'intérieur du cadre (`outline-offset` négatif) : dans la carte de la
 * conversation, le haut de l'anneau, dessiné au-dehors, était coupé par le conteneur qui se replie
 * (`overflow: hidden`, `DecisionCard`). Le guide conseille un décalage qui écarte l'anneau de
 * l'élément ; vers l'intérieur, il l'écarte aussi du texte (`p-3`), sans dépendre du conteneur.
 */
export function ApprovalDetails({
  approvalId,
  args,
  subject,
  toolRef,
  destination,
  linksToDocs,
  mailSender,
  suiteDestinationUrl,
  target,
  agendaNames,
  className,
}: {
  /** #1151 : la demande, pour lire dans Docs l'accès des destinataires d'un lien. */
  approvalId?: string;
  args: unknown;
  /** Escouade (#823) : ce que la carte demande, son titre, qui donne à la zone un nom à elle. */
  subject: string;
  /** Escouade (#470) : l'outil dont viennent les arguments, pour les nommer dans sa langue. */
  toolRef: string;
  destination?: unknown;
  linksToDocs?: boolean;
  mailSender?: string;
  suiteDestinationUrl?: string;
  /** Escouade (#819) : ce que vise l'action (`action.target`), où est l'adresse d'un lien suivi. */
  target?: unknown;
  /** #1904 : les noms des agendas (`action.agendaNames`), à la place de leurs identifiants. */
  agendaNames?: readonly AgendaName[];
  className?: string;
}) {
  const notice = useId();
  const { frame, scrolls } = useScrolls();
  const details = approvalDetailLines({
    args,
    toolRef,
    destination,
    target,
    mailSender,
    agendaNames,
  });
  if (details.length === 0) return null;
  // #1080. Le nombre d'accès ne permet pas de connaître les membres des équipes.
  const folderId =
    toolRef === "lasuite-drive/upload_file" &&
    args &&
    typeof args === "object" &&
    "folderId" in args
      ? args.folderId
      : undefined;
  // #1284. Au-delà des 2 000 caractères de l'aperçu ordinaire, le contenu
  // sous parent reste entier mais le cadre peut ne montrer que son titre.
  const longDocument =
    toolRef === "lasuite-docs/create_document" &&
    args &&
    typeof args === "object" &&
    "parentId" in args &&
    typeof args.parentId === "string" &&
    args.parentId.trim() &&
    "content" in args &&
    typeof args.content === "string" &&
    args.content.length > 2_000;
  const warning = linksToDocs
    ? docsAccessWarning()
    : typeof folderId === "string" && folderId
      ? t(
          "Le nombre d'accès ne dit pas qui peut lire le fichier. Vérifiez aussi les équipes et les dossiers parents.",
          "The access count does not tell you who can read the file. Check teams and parent folders too.",
        )
      : longDocument
        ? t(
            "Faites défiler le texte pour relire le document jusqu'à la fin.",
            "Scroll through the text to review the entire document.",
          )
        : undefined;
  // #1049. L'adresse vient de la demande en attente, jamais des arguments du modèle.
  const destinationLabel =
    toolRef === "lasuite-docs/create_document"
      ? t(
          "Ouvrir le document parent dans Docs",
          "Open the parent document in Docs",
        )
      : toolRef === "lasuite-drive/upload_file"
        ? t("Ouvrir le dossier dans Fichiers", "Open the folder in Drive")
        : null;
  return (
    <>
      {destinationLabel &&
        suiteDestinationUrl &&
        /^https?:\/\//.test(suiteDestinationUrl) && (
          <a
            className="inline-flex items-center gap-1 text-sm text-link underline underline-offset-4"
            href={suiteDestinationUrl}
            rel="noopener noreferrer"
            target="_blank"
          >
            {destinationLabel}
            <IconExternalLink aria-hidden="true" className="size-4 shrink-0" />
            <span className="sr-only">
              {t(" (nouvel onglet)", " (new tab)")}
            </span>
          </a>
        )}
      {warning && (
        <p id={notice} className="text-sm font-medium">
          {warning}
        </p>
      )}
      {linksToDocs && approvalId ? (
        <AccesDocsDestinataires approvalId={approvalId} />
      ) : null}
      <section
        aria-describedby={warning ? notice : undefined}
        aria-label={nomDuCadre(
          isMailDraft(toolRef)
            ? { fr: "Détails du brouillon", en: "Draft details" }
            : toolRef === MICROSOFT_EVENT || isAgendaEvent(toolRef)
              ? { fr: "Détails de l'événement", en: "What it would send" }
              : { fr: "Ce qui serait envoyé", en: "What it would send" },
          subject,
          details,
        )}
        // Escouade (#822) : `cadre-suite` (styles.css) pose une ombre sur le bord derrière lequel le
        // texte continue, pour qu'aucune fin ne se cache hors de la vue sans que rien ne le dise.
        className={cn(
          "cadre-suite max-h-52 overflow-auto rounded bg-muted p-3 text-xs focus-visible:outline-2 focus-visible:outline-ring focus-visible:-outline-offset-2",
          className,
        )}
        ref={frame}
        // Overflow regions need keyboard focus to scroll in Safari; the region has an accessible name.
        tabIndex={scrolls ? 0 : undefined}
      >
        <dl className="space-y-1">
          {details.map((detail) => (
            <div key={detail.label}>
              <dt className="font-medium">{detail.label}</dt>
              <dd className="whitespace-pre-wrap break-words text-muted-foreground">
                {detail.value}
              </dd>
            </div>
          ))}
        </dl>
      </section>
    </>
  );
}

function useRequestDecision(request: WaitingRequest) {
  const cache = useQueryClient();
  const decision = useMutation(
    decideApprovalMutationOptions(cache, undefined, request),
  );
  const paused = useDecisionPaused(request) && !decision.isPending;
  const decide = (choice: ApprovalDecision) => {
    if (decisionBlockedOffline(request)) return;
    decision.mutate({ id: request.id, choice });
  };
  return { decision, decide, paused };
}

/**
 * An action waiting on a decision, decided on the row's own footer line, in from the edge by the
 * icon and its gap so the buttons line up with the text, as a task's and an item's do beside it.
 */
function RequestRow({
  request,
  botName,
}: {
  request: WaitingRequest;
  botName: string;
}) {
  const { decision, decide, paused } = useRequestDecision(request);
  if (request.gristSuspended) return <GristSuspended />;
  if (paused) return <DecisionPaused request={request} />;
  const words = approvalWords(request.action);
  return (
    <Item size="sm">
      <ItemMedia variant="icon">
        <IconHandStop />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="line-clamp-none">
          {t(
            `${botName} demande à : ${words.action}`,
            `${botName} wants to ${words.action}`,
          )}
        </ItemTitle>
        <ItemDescription className="line-clamp-none break-all">
          {words.place}
        </ItemDescription>
        {request.action.policy ? (
          <p className="text-sm">
            {request.action.policy.behaviour === "hand_off"
              ? t("Confié à vous : ", "Handed to you: ")
              : ""}
            {approvalReasonForPerson(request.action.policy, request.action)}
          </p>
        ) : null}
        <ApprovalDetails
          agendaNames={request.action.agendaNames}
          mailSender={request.action.mailSender}
          suiteDestinationUrl={request.action.suiteDestinationUrl}
          approvalId={request.id}
          linksToDocs={request.action.linksToDocs}
          destination={request.action.notionDestination}
          args={request.action.args}
          subject={approvalPhrase(request.action)}
          className="mt-1"
          target={request.action.target}
          toolRef={request.action.toolRef}
        />
      </ItemContent>
      {request.action.policy?.behaviour === "hand_off" ? (
        <ItemFooter className="flex-wrap justify-start pl-11">
          <Button
            disabled={decision.isPending}
            onClick={() => decide("handled")}
            size="sm"
          >
            {t("Je l'ai fait moi-même", "I did it myself")}
          </Button>
          <Button
            disabled={decision.isPending}
            onClick={() => decide("deny")}
            size="sm"
            variant="outline"
          >
            {t("Ne pas le faire", "Don't do it")}
          </Button>
        </ItemFooter>
      ) : (
        <ItemFooter className="flex-wrap justify-start pl-11">
          <Button
            disabled={decision.isPending}
            onClick={() => decide("allow_once")}
            size="sm"
          >
            {t("Autoriser une fois", "Allow once")}
          </Button>
          {offersStandingRule(request.action) ? (
            <>
              <Button
                disabled={decision.isPending}
                onClick={() => decide("allow_conversation")}
                size="sm"
                variant="outline"
              >
                {t("Pour cette conversation", "Allow for this conversation")}
              </Button>
              <Button
                disabled={decision.isPending}
                onClick={() => decide("allow_always")}
                size="sm"
                variant="outline"
              >
                {t("Toujours ici", "Always allow here")}
              </Button>
            </>
          ) : null}
          <Button
            disabled={decision.isPending}
            onClick={() => decide("deny")}
            size="sm"
            variant="outline"
          >
            {t("Refuser", "Deny")}
          </Button>
        </ItemFooter>
      )}
      {decision.error ? (
        <p role="alert" className="basis-full pl-11 text-sm text-destructive">
          {decision.error.message}
        </p>
      ) : null}
    </Item>
  );
}

/**
 * The waiting questions and actions under each Bot's header on the Needs you board, questions first,
 * each with when it was asked so the header can say how long it has waited.
 */
export function useWaitingByBot(agentId: string | undefined) {
  const waiting = useWaiting(agentId);
  const byBot = new Map<string, { rows: ReactNode[]; times: string[] }>();
  const add = (botId: string, row: ReactNode, at: string) => {
    const group = byBot.get(botId) ?? { rows: [], times: [] };
    group.rows.push(row);
    group.times.push(at);
    byBot.set(botId, group);
  };
  for (const question of waiting.questions)
    add(
      question.conversationBotId ?? question.botId,
      <QuestionBoardRow
        key={`${waiting.session}-question-${question.id}`}
        question={question}
      />,
      question.createdAt,
    );
  for (const request of waiting.pending)
    add(
      request.action.botId,
      <RequestBoardRow
        key={`${waiting.session}-request-${request.id}`}
        request={request}
      />,
      request.createdAt,
    );
  return { error: waiting.error, byBot };
}

/**
 * A question on the board: one line, and Answer (or a click on it) opens a dialog with the whole
 * question, why the Bot stopped, and the box to answer in. A question can run to a paragraph, and a
 * dialog gives it room without stretching the list.
 */
/**
 * A question, answered in the conversation it was asked in: Answer and the row itself open it, where
 * the question waits above the composer. A question with no conversation on record is answered in a
 * dialog instead.
 */
function QuestionBoardRow({ question }: { question: WaitingQuestion }) {
  const navigate = useNavigate();
  const [answering, setAnswering] = useState(false);
  const { channelId } = question;
  const open = () =>
    channelId
      ? navigate({ to: "/channel/$channelId", params: { channelId } })
      : setAnswering(true);
  const dismiss = useMutation(
    dismissPersonQuestionMutationOptions(queryClient),
  );
  return (
    <>
      <BoardRow
        actions={
          <>
            <Button onClick={open} size="sm">
              {t("Répondre", "Answer")}
            </Button>
            {/* Put it down unanswered: the Bot is not resumed, and nothing is sent to it. */}
            <Button
              aria-label={t(
                `Écarter ${question.question}`,
                `Dismiss ${question.question}`,
              )}
              disabled={dismiss.isPending}
              onClick={() => dismiss.mutate({ id: question.id })}
              size="icon-sm"
              variant="ghost"
            >
              <IconX />
            </Button>
          </>
        }
        detail={question.why}
        icon={<IconMessageQuestion />}
        meta={[
          dismiss.error ? (
            <span className="text-destructive" key="error" role="alert">
              {dismiss.error.message}
            </span>
          ) : null,
        ]}
        onSelect={open}
        title={question.question}
        waiting
      />
      <AnswerDialog
        onOpenChange={setAnswering}
        open={answering}
        question={question}
      />
    </>
  );
}

/** Whether the send shortcut is ⌘ or Ctrl, as the person's keyboard says it. */
const MAC =
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad/.test(navigator.platform);

/**
 * Answering a Bot's question, laid out as a reply: who asked and when, the question itself as the
 * heading with the Bot's reason under it, and one box to answer in with Send in its corner. ⌘↵ or
 * Ctrl↵ sends; Escape or the close button puts it away with nothing sent.
 */
function AnswerDialog({
  question,
  open,
  onOpenChange,
}: {
  question: WaitingQuestion;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { text, setText, answer, ready, send } = useQuestionAnswer(
    question.id,
    () => onOpenChange(false),
  );
  const agents = useQuery(agentListQueryOptions());
  const asker = question.conversationBotId ?? question.botId;
  const bot = agents.data?.find((agent) => agent.id === asker);
  const name = bot?.name ?? t("Votre collègue IA", "Your Bot");
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="gap-5 sm:max-w-xl">
        <DialogHeader className="gap-3">
          <div className="flex items-center gap-2 text-muted-foreground text-xs">
            <BotOrb name={name} seed={bot?.avatarSeed || asker} size={20} />
            <span className="font-medium text-foreground">{name}</span>
            <span aria-hidden>·</span>
            <span>
              {t("a demandé", "asked")} {relativeTime(question.createdAt)}
            </span>
          </div>
          <DialogTitle className="whitespace-pre-wrap font-medium text-base leading-snug">
            {question.question}
          </DialogTitle>
          {question.why ? (
            <DialogDescription className="whitespace-pre-wrap">
              {question.why}
            </DialogDescription>
          ) : (
            <DialogDescription className="sr-only">
              {t(
                `${name} attend votre réponse pour continuer.`,
                `${name} stopped until you answer.`,
              )}
            </DialogDescription>
          )}
        </DialogHeader>
        <InputGroup>
          <InputGroupTextarea
            aria-label={t("Votre réponse", "Your answer")}
            autoFocus
            className="min-h-28"
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                send();
              }
            }}
            placeholder={t(`Répondre à ${name}`, `Reply to ${name}`)}
            value={text}
          />
          <InputGroupAddon align="block-end">
            {answer.error ? (
              <InputGroupText className="text-destructive text-xs" role="alert">
                {answer.error.message}
              </InputGroupText>
            ) : (
              <InputGroupText className="gap-1 font-normal text-xs">
                {/* Keys drawn as the Settings shortcuts are, so the glyphs sit centred on the row. */}
                {[MAC ? "⌘" : "Ctrl", "↵"].map((key) => (
                  <kbd
                    className="inline-flex h-5 min-w-5 items-center justify-center rounded-md border bg-muted px-1 font-sans text-[11px] text-muted-foreground leading-none"
                    key={key}
                  >
                    {key}
                  </kbd>
                ))}
                <span className="ml-0.5">{t("pour envoyer", "to send")}</span>
              </InputGroupText>
            )}
            <InputGroupButton
              className="ml-auto"
              disabled={!ready}
              onClick={send}
              size="sm"
              variant="default"
            >
              {answer.isPending
                ? t("Envoi…", "Sending…")
                : t("Envoyer la réponse", "Send answer")}
            </InputGroupButton>
          </InputGroupAddon>
        </InputGroup>
      </DialogContent>
    </Dialog>
  );
}

/**
 * An action on the board: what it wants to do and where, with Deny and Allow on the right, and
 * Allow for this conversation and Always allow here in the menu. Where it acts and what it would send are always on screen, whole:
 * nobody allows something they were not shown.
 */
function RequestBoardRow({ request }: { request: WaitingRequest }) {
  const { decision, decide, paused } = useRequestDecision(request);
  if (request.gristSuspended) return <GristSuspended />;
  if (paused) return <DecisionPaused request={request} />;
  const words = approvalWords(request.action);
  const handOff = request.action.policy?.behaviour === "hand_off";
  const action = words.action.charAt(0).toUpperCase() + words.action.slice(1);
  return (
    <BoardRow
      actions={
        handOff ? (
          <>
            <Button
              disabled={decision.isPending}
              onClick={() => decide("deny")}
              size="sm"
              variant="outline"
            >
              {t("Ne pas le faire", "Don't do it")}
            </Button>
            <Button
              disabled={decision.isPending}
              onClick={() => decide("handled")}
              size="sm"
            >
              {t("Je l'ai fait moi-même", "I did it myself")}
            </Button>
          </>
        ) : (
          <>
            <Button
              disabled={decision.isPending}
              onClick={() => decide("deny")}
              size="sm"
              variant="outline"
            >
              {t("Refuser", "Deny")}
            </Button>
            <Button
              disabled={decision.isPending}
              onClick={() => decide("allow_once")}
              size="sm"
            >
              {t("Autoriser", "Allow")}
            </Button>
            {offersStandingRule(request.action) ? (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      aria-label={t(
                        `Plus d'options pour ${words.action}`,
                        `More for ${words.action}`,
                      )}
                      size="icon-sm"
                      variant="ghost"
                    />
                  }
                >
                  <IconDots />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    disabled={decision.isPending}
                    onClick={() => decide("allow_conversation")}
                  >
                    {t(
                      "Pour cette conversation",
                      "Allow for this conversation",
                    )}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={decision.isPending}
                    onClick={() => decide("allow_always")}
                  >
                    {t("Toujours ici", "Always allow here")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </>
        )
      }
      detail={words.place}
      icon={<IconHandStop />}
      meta={[
        request.action.policy ? (
          <span key="why">
            {handOff ? t("Confié à vous : ", "Handed to you: ") : ""}
            {approvalReasonForPerson(request.action.policy, request.action)}
          </span>
        ) : null,
        decision.error ? (
          <span className="text-destructive" key="error" role="alert">
            {decision.error.message}
          </span>
        ) : null,
      ]}
      more={
        <ApprovalDetails
          agendaNames={request.action.agendaNames}
          mailSender={request.action.mailSender}
          suiteDestinationUrl={request.action.suiteDestinationUrl}
          approvalId={request.id}
          linksToDocs={request.action.linksToDocs}
          destination={request.action.notionDestination}
          subject={approvalPhrase(request.action)}
          args={request.action.args}
          target={request.action.target}
          toolRef={request.action.toolRef}
        />
      }
      open
      title={action}
      waiting
      wholeDetail
    />
  );
}

/** The waiting questions and actions as rows, questions first, for a card that may hold more. */
export function useWaitingRows(agentId: string | undefined) {
  const waiting = useWaiting(agentId);
  const botName = useBotNames();
  return {
    error: waiting.error,
    rows: [
      ...waiting.questions.map((question) => (
        <QuestionRow
          botName={botName(question.botId)}
          key={`${waiting.session}-question-${question.id}`}
          question={question}
        />
      )),
      ...waiting.pending.map((request) => (
        <RequestRow
          botName={botName(request.action.botId)}
          key={`${waiting.session}-request-${request.id}`}
          request={request}
        />
      )),
    ],
  };
}

/**
 * Questions and actions waiting on the person, one row each, decided where it is shown: the answer
 * box and the decision buttons sit on the row's own footer line. Given a Bot, only that Bot's. The
 * same requests the conversation draws inline, so a decision made in either place is the one
 * decision.
 */
export function WaitingForYou({ agentId }: { agentId?: string }) {
  const { error, rows } = useWaitingRows(agentId);
  return (
    <>
      {error ? (
        <p role="alert" className="mt-4 text-sm text-destructive">
          {error.message}
        </p>
      ) : null}
      {rows.length > 0 ? (
        <PageRows>
          {rows.map((row, index) => (
            <Fragment key={row.key}>
              {index > 0 ? <Separator /> : null}
              {row}
            </Fragment>
          ))}
        </PageRows>
      ) : null}
    </>
  );
}
