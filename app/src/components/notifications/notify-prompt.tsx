import { IconBell } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { type ApprovalInboxData, approvalInboxOptions } from "@/lib/approvals";
import { t } from "@/lib/i18n";
import {
  requestNotificationPermission,
  useNotificationPermission,
} from "@/lib/notifications/permission";
import { queryClient } from "@/query-client";

/** Set once somebody answers the prompt either way, so it is offered once per browser. */
export const NOTIFY_PROMPT_KEY = "openbot-notify-prompt-answered";

/**
 * Escouade (#530) : la durée d'un tour au-delà de laquelle l'offre paraît. Un tour plus court se lit
 * en restant sur la page ; au-delà, la personne a pu partir ailleurs, et la notification sert.
 */
export const NOTIFY_PROMPT_AFTER_MS = 20_000;

function answered(): boolean {
  try {
    return localStorage.getItem(NOTIFY_PROMPT_KEY) !== null;
  } catch {
    // Storage refused: offer it, and the browser's own answer still hides it once given.
    return false;
  }
}

function remember() {
  try {
    localStorage.setItem(NOTIFY_PROMPT_KEY, new Date().toISOString());
  } catch {
    // Nothing to keep it in. The browser's answer hides it from now on anyway.
  }
}

/**
 * The offer to turn on notifications. Where it is made, and when, is the caller's:
 * `NotifyPromptWhenUseful` makes it in a conversation at the moment a notification would serve.
 *
 * Only while the browser has not been asked. A yes or a no in the browser's prompt hides it for
 * good, and Not now hides it in this browser. A Bot's page still offers notifications afterwards.
 *
 * Escouade (#530) : COMPACT DANS UNE COLONNE ÉTROITE. Sur un téléphone, la carte prenait environ 15 %
 * de l'écran : l'icône, la phrase sur deux lignes, puis les deux boutons sur une ligne à eux. Elle
 * mesure sa propre largeur (`@container`, Modern Web Guidance « size-aware-styling ») : étroite, une
 * seule rangée, sans icône, une phrase courte et « Activer » ; à partir de 28rem, la carte entière.
 * Le conteneur est la carte elle-même, sœur de la zone de saisie et non son ancêtre : le menu @ de
 * la saisie, en `position: fixed`, ne prend pas la carte pour bloc conteneur.
 */
export function NotifyPrompt() {
  const permission = useNotificationPermission();
  const [dismissed, setDismissed] = useState(answered);
  if (permission !== "default" || dismissed) return null;

  return (
    <Item
      // The composer's own surface, so the card reads as part of it rather than see-through.
      className="@container mb-2 flex-nowrap gap-2 bg-card px-3 py-2 @md:flex-wrap @md:gap-3 @md:px-4 @md:py-3.5"
      data-notify-prompt=""
      size="sm"
      variant="outline"
    >
      <ItemMedia className="hidden @md:flex" variant="icon">
        <IconBell />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="line-clamp-2 text-pretty font-normal @md:font-medium">
          <span className="@md:hidden">
            {t(
              "Être prévenu quand votre collègue IA termine ?",
              "Get notified when your Bot finishes?",
            )}
          </span>
          <span className="hidden @md:inline">
            {t(
              "Soyez prévenu quand votre collègue IA termine ou attend votre validation.",
              "Get notified when your Bot finishes or needs your approval.",
            )}
          </span>
        </ItemTitle>
      </ItemContent>
      <ItemActions className="shrink-0 gap-1 @md:gap-2">
        <Button
          onClick={() => {
            remember();
            setDismissed(true);
          }}
          size="sm"
          variant="ghost"
        >
          {t("Plus tard", "Not now")}
        </Button>
        <Button
          // The whole name in every width: the short label below is where it starts (WCAG 2.5.3).
          aria-label={t("Activer les notifications", "Enable notifications")}
          onClick={() => {
            remember();
            // A prompt closed without an answer leaves the browser at "default": hide it anyway.
            void requestNotificationPermission().then(() => setDismissed(true));
          }}
          size="sm"
          variant="outline"
        >
          <span className="@md:hidden">{t("Activer", "Enable")}</span>
          <span className="hidden @md:inline">
            {t("Activer les notifications", "Enable notifications")}
          </span>
        </Button>
      </ItemActions>
    </Item>
  );
}

/**
 * Escouade (#530) : un tour en cours depuis `after` millisecondes. Vrai dès que le délai passe
 * pendant le tour, et faux pour un tour qui finit avant ; un tour suivant repart de zéro.
 */
export function useLongTurn(busy: boolean, after: number): boolean {
  const [long, setLong] = useState(false);
  useEffect(() => {
    if (!busy) {
      setLong(false);
      return;
    }
    const timer = window.setTimeout(() => setLong(true), after);
    return () => window.clearTimeout(timer);
  }, [busy, after]);
  return busy && long;
}

/** Whether something in this conversation waits on the person: an action to allow, or a question. */
function waitsInThread(
  inbox: ApprovalInboxData,
  threadId: string | undefined,
): boolean {
  if (!threadId) return false;
  return (
    inbox.requests.some(
      (request) =>
        request.status === "pending" && request.action.threadId === threadId,
    ) || inbox.questions.some((question) => question.threadId === threadId)
  );
}

/**
 * Escouade (#530) : L'OFFRE AU MOMENT OÙ ELLE SERT, PAS DÈS LE PREMIER TOUR.
 *
 * Elle paraissait au-dessus de la saisie dès que la personne avait écrit, dans chaque conversation,
 * tant qu'elle n'y avait pas répondu. Elle paraît maintenant quand une notification servirait :
 *
 * - un tour dure plus de `NOTIFY_PROMPT_AFTER_MS` (20 s) ;
 * - le collègue IA attend la personne dans cette conversation : une question (`waiting`, ce que la
 *   conversation sait déjà), ou une validation, lue dans la boîte des validations, pour ce fil.
 *
 * Une fois parue, elle reste jusqu'à ce que la personne y réponde, ou quitte la conversation : un
 * tour qui finit à 21 s ne la retire pas sous son pointeur. « Plus tard » et « Activer » la retirent
 * de ce navigateur pour de bon (`NOTIFY_PROMPT_KEY`), comme avant ; la page d'un collègue IA garde
 * sa ligne « Notifications du navigateur ».
 *
 * La boîte des validations n'est lue que tant que l'offre peut paraître, et par la même clé que la
 * barre latérale, qui l'interroge déjà : aucune requête de plus.
 */
export function NotifyPromptWhenUseful({
  busy,
  waiting = false,
  threadId,
  after = NOTIFY_PROMPT_AFTER_MS,
}: {
  /** A turn is in flight. */
  busy: boolean;
  /** The Bot waits on the person in this conversation: a question above the composer. */
  waiting?: boolean;
  /** This conversation's thread, to find an approval waiting in it. */
  threadId?: string;
  /** How long a turn runs before the offer is made. */
  after?: number;
}) {
  const permission = useNotificationPermission();
  const offerable = permission === "default" && !answered();
  const awaitingYou = useQuery(
    {
      ...approvalInboxOptions(),
      enabled: offerable && Boolean(threadId),
      select: (inbox: ApprovalInboxData) => waitsInThread(inbox, threadId),
    },
    queryClient,
  ).data;
  const longTurn = useLongTurn(busy, after);
  const [due, setDue] = useState(false);
  if (!due && (longTurn || waiting || awaitingYou === true)) setDue(true);
  return due ? <NotifyPrompt /> : null;
}
