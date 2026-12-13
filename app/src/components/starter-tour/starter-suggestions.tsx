import { isStarterTourAgent } from "@openbot/shared/starter-tour";
import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { ColleagueFace } from "@/components/agents/colleague-face";
import { type Accueil, accueilQueryOptions } from "@/lib/accueil/queries";
import { nomCollegue } from "@/lib/agents/nom-collegue";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { t } from "@/lib/i18n";
import { userPreferencesQueryOptions } from "@/lib/settings/message-list";
import { showStarterTour } from "./suggestions";

type Props = {
  agentId: string | undefined;
  /**
   * La page d'accueil : aucune conversation encore, et chaque proposition part à son collègue. Les
   * trois montrées s'y affichent tant que la conversation de départ n'est pas retenue.
   */
  home?: boolean;
  channelId?: string;
  disabled?: boolean;
  /** Le message de la proposition, et le collègue IA qui la porte, à qui il part. */
  onSelect: (message: string, agentId: string) => unknown | Promise<unknown>;
};

/**
 * Escouade (#84, spec 03 §3) : les propositions de première tâche, calculées par le serveur pour la
 * personne (`GET /api/accueil`) ; le navigateur ne filtre rien de plus que la conversation où il les
 * montre.
 *
 * - Avant toute conversation de départ (`starterTourChannelId` absent), sur la page d'accueil ou
 *   dans une nouvelle conversation avec un collègue de départ : les trois montrées, chacune avec
 *   l'avatar et le nom de son collègue. Une proposition d'un autre collègue part à lui (`onSelect`).
 * - Dans la conversation de départ : seulement les propositions de son collègue.
 */
export function StarterSuggestions(props: Props) {
  if (!props.agentId && !props.home) return null;
  return <EligibleStarterSuggestions {...props} />;
}

function EligibleStarterSuggestions(props: Props) {
  const { data: user } = useQuery(currentUserQueryOptions());
  const preferences = useQuery({
    ...userPreferencesQueryOptions(user?.id),
    // A tour claimed in another window must not repeat on return.
    refetchOnWindowFocus: true,
  });
  // Demandé seulement là où des propositions peuvent encore s'afficher : une fois la conversation de
  // départ retenue, ni la page d'accueil ni une autre conversation ne relisent l'accueil pour elles.
  // Escouade (#540) : l'accueil d'un nouveau sujet le lit, lui, pour les amorces de son collègue IA
  // (`AmorcesDuCollegue`).
  const visible =
    !!preferences.data && showStarterTour(preferences.data, props.channelId);
  const accueil = useQuery({
    ...accueilQueryOptions(),
    enabled: !!user && visible,
  });
  if (!user || !visible || !accueil.data) return null;
  const shown = propositionsFor(accueil.data, props);
  if (shown.length === 0) return null;
  return (
    <StarterSuggestionChoices
      collegues={accueil.data.collegues}
      disabled={props.disabled}
      onSelect={props.onSelect}
      propositions={shown}
    />
  );
}

/**
 * Ce que montre cette page. Sur la page d'accueil, les trois montrées. Avant que la conversation
 * existe, les trois montrées, si son collègue est un collègue de départ (ou celui du bouton de « Vos
 * collègues IA ») ; une fois retenue, celles de son collègue seul.
 */
export function propositionsFor(
  accueil: Accueil,
  { agentId, home, channelId }: Pick<Props, "agentId" | "home" | "channelId">,
): Accueil["propositions"] {
  if (channelId)
    return accueil.retenues
      .filter((proposition) => proposition.agentId === agentId)
      .slice(0, 3);
  if (home) return accueil.propositions;
  const depart = accueil.cible
    ? [...accueil.depart, accueil.cible]
    : accueil.depart;
  return agentId && isStarterTourAgent(agentId, depart)
    ? accueil.propositions
    : [];
}

function StarterSuggestionChoices({
  propositions,
  collegues,
  onSelect,
  disabled = false,
}: {
  propositions: Accueil["propositions"];
  collegues: Accueil["collegues"];
  onSelect: Props["onSelect"];
  disabled?: boolean;
}) {
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);

  const choose = async (proposition: Accueil["propositions"][number]) => {
    if (disabled || sendingRef.current) return;
    setError(null);
    sendingRef.current = true;
    setSending(true);
    try {
      await onSelect(proposition.message, proposition.agentId);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : t(
              "Cette tâche n'a pas pu démarrer. Réessayez.",
              "Couldn't start that task. Try again.",
            ),
      );
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  return (
    /*
     * Inset by the composer's own padding (`px-3`), so the first task lines up with "Ask anything"
     * rather than with the composer's border. `mb-3` is the app's gap between stacked controls.
     */
    <section
      aria-label={t("Tâches de démarrage", "Starter tasks")}
      className="relative mb-3 w-full max-w-2xl px-3"
    >
      <ul className="flex flex-wrap gap-1">
        {propositions.map((proposition) => {
          const collegue = collegues.find(
            (candidate) => candidate.id === proposition.agentId,
          );
          const name = collegue ? nomCollegue(collegue) : null;
          return (
            <li key={`${proposition.agentId}:${proposition.title}`}>
              <button
                className="inline-flex min-h-8 items-center gap-1.5 rounded-full border border-border px-2 py-1 text-left text-muted-foreground text-xs leading-4 outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 motion-reduce:transition-none"
                data-starter-agent={proposition.agentId}
                disabled={disabled || sending}
                onClick={() => {
                  void choose(proposition);
                }}
                type="button"
              >
                {collegue ? (
                  // Le nom est dit en toutes lettres à côté : la tête n'est qu'une image.
                  <span aria-hidden="true" className="inline-flex">
                    <ColleagueFace
                      name={collegue.name}
                      seed={collegue.avatarSeed}
                      size={16}
                    />
                  </span>
                ) : null}
                <span className="text-foreground">{proposition.title}</span>
                {/* Une espace, pour qu'un lecteur d'écran ne colle pas le titre au nom. */}
                {name ? " " : null}
                {name ? (
                  <span data-starter-colleague="">
                    {t(`avec ${name}`, `with ${name}`)}
                  </span>
                ) : null}
              </button>
            </li>
          );
        })}
      </ul>
      {error ? (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}
