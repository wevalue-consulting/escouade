import type { CopilotChatSuggestionViewProps } from "@copilotkit/react-core/v2";
import { t } from "@/lib/i18n";

type StarterSuggestion = CopilotChatSuggestionViewProps["suggestions"][number];

/** Draws editable controls, so it needs generated interfaces switched on for this installation. */
export const INTERACTIVE_STARTER: StarterSuggestion = {
  title: t("Construire un budget de voyage", "Build a trip budget"),
  message: t(
    "Construis dans cette conversation un budget interactif pour un week-end. Commence avec transport 100 €, hébergement 200 € et repas 80 €. Laisse-moi modifier chaque poste et voir le total se mettre à jour immédiatement. Utilise des montants d'exemple clairement indiqués, pas des prix réels.",
    "Build an interactive weekend trip budget in this conversation. Start with transport $100, lodging $200 and food $80. Let me edit each cost and see the total update immediately. Use clearly labeled sample amounts, not live prices.",
  ),
  isLoading: false,
};

/**
 * A tour of what a Bot does best: search with a chart, its own computer, a connected app, and an
 * interface it draws. Starter requests are ordinary user messages, never Bot instructions or
 * generated suggestions.
 */
export const STARTER_SUGGESTIONS: CopilotChatSuggestionViewProps["suggestions"] =
  [
    {
      title: t("Graphique de Hacker News", "Chart Hacker News"),
      message: t(
        "Utilise la recherche web pour trouver les 10 premiers articles de la page d'accueil de Hacker News en ce moment. Montre-moi un graphique en barres selon leurs points, puis liste-les avec leurs points et leurs liens.",
        "Use web search to find the top 10 stories on the Hacker News front page right now. Show me a bar chart of them by points, then list them with their points and links.",
      ),
      isLoading: false,
    },
    {
      title: t("Parcourir Google Maps", "Browse Google Maps"),
      message: t(
        "Utilise ton navigateur pour ouvrir Google Maps et vérifier les horaires d'ouverture du British Museum le samedi. Puis obtiens l'itinéraire à pied depuis la gare de King's Cross, détaille-le étape par étape, et dis-moi à quelle heure partir pour arriver à l'ouverture. Ne te connecte à rien et ne modifie rien.",
        "Use your browser to open Google Maps and check the British Museum's Saturday opening hours. Then get walking directions from King's Cross station, list them step by step, and tell me when to leave to arrive at opening time. Don't sign in or change anything.",
      ),
      isLoading: false,
    },
    {
      title: t("Trier ma boîte de réception", "Triage my inbox"),
      message: t(
        "Utilise Gmail pour lire mes e-mails des dernières 24 heures et dis-moi les 2 qui demandent le plus mon attention, et pourquoi. Ne marque rien comme lu et ne modifie rien. Si Gmail n'est pas connecté, aide-moi à le connecter ici, puis poursuis cette demande.",
        "Use Gmail to read my emails from the past 24 hours and tell me the top 2 that need my attention, and why. Don't mark anything as read or change anything. If Gmail isn't connected, help me connect it here, then continue this request.",
      ),
      isLoading: false,
    },
    INTERACTIVE_STARTER,
  ];

export type StarterTourState = {
  starterTourChannelId?: string;
};

/** Before a conversation exists, offer the unclaimed tour. Afterwards, only its saved conversation. */
export function showStarterTour(
  state: StarterTourState,
  channelId?: string,
): boolean {
  return channelId
    ? state.starterTourChannelId === channelId
    : state.starterTourChannelId === undefined;
}
