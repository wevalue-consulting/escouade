import { useQuery } from "@tanstack/react-query";
import { DemoFace } from "@/components/onboarding/demo-face";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { DemoStage } from "../demo-stage";

/** What a card needs. Examples carry these and nothing more. */
type TeamCard = Pick<AgentProfile, "id" | "name" | "avatarSeed"> & {
  /** Escouade (#184) : chef d'équipe, ce qui pose la pastille du béret sur sa tête. */
  isTeamLead?: boolean;
  /** What it does, in a few words. */
  role: string;
  /** Invented, to show what a team looks like: dimmed and labelled, never read as a Bot here. */
  example?: boolean;
};

/**
 * Stand-ins for a deployment with fewer than three public Bots to show. Invented names on purpose:
 * they illustrate a team without claiming any of these exist here. Their seeds draw three different
 * faces. None is a team lead: the béret marks a real one.
 */
const EXAMPLES: TeamCard[] = [
  {
    id: "example-research",
    name: t("Chargé de recherche", "Research Analyst"),
    avatarSeed: "example-research",
    role: t("Trouve et compare", "Finds and compares"),
  },
  {
    id: "example-data",
    name: t("Analyste de données", "Data Analyst"),
    avatarSeed: "data-analyst",
    role: t("Lit les chiffres", "Reads the numbers"),
  },
  {
    id: "example-support",
    name: t("Accueil des usagers", "Support Desk"),
    avatarSeed: "example-support-agent",
    role: t("Répond aux usagers", "Answers customers"),
  },
];

/**
 * The Bots a team card shows: real public Bots first, examples topping up a sparse deployment.
 *
 * Escouade (#184) : le chef d'équipe passe en tête, comme à l'étape « Vos collègues IA », pour que
 * sa pastille du béret se voie même quand plus de trois collègues IA sont partagés.
 */
export function teamCards(agents: AgentProfile[] | undefined): TeamCard[] {
  const shared =
    agents?.filter((agent) => !agent.mine && agent.visibility === "public") ??
    [];
  // Un tri stable : les autres gardent l'ordre de la liste.
  const leadFirst = [...shared].sort(
    (a, b) => Number(b.isTeamLead === true) - Number(a.isTeamLead === true),
  );
  return [
    ...leadFirst.slice(0, 3).map((agent) => ({
      id: agent.id,
      name: agent.name,
      avatarSeed: agent.avatarSeed,
      isTeamLead: agent.isTeamLead === true,
      role: agent.title,
    })),
    // Slicing past the end is [], so three or more real Bots take no examples at all.
    ...EXAMPLES.slice(shared.length).map((example) => ({
      ...example,
      example: true,
    })),
  ];
}

/**
 * Your team of Bots: three Bots, each with its own face, and a place for one of yours. One at a
 * time, a Bot picks something up and works on it, so the cards read as a team.
 *
 * Escouade (#184, spec 10 §2) : la tête de chaque collègue IA (sa graine, `avatarSeed`), à la place
 * de l'orbe d'OpenBot, au travail à son tour, au repos sinon et quand l'image ne joue pas. Le chef
 * d'équipe porte la pastille du béret, comme à l'étape « Vos collègues IA ».
 */
export function TeamDemo() {
  const { data: agents } = useQuery(agentListQueryOptions());
  const cards = teamCards(agents);
  return (
    <DemoStage
      beats={cards.length}
      className="flex flex-col gap-2.5 p-4 sm:p-6"
      kind="team"
      label={(() => {
        const listed = cards
          .map(
            (card) =>
              `${card.name} (${card.example ? t("exemple", "example") : t("disponible", "available")})`,
          )
          .join(", ");
        return t(
          `Collègues IA avec qui travailler : ${listed}, et l'un des vôtres`,
          `Bots you can work with: ${listed}, and one of your own`,
        );
      })()}
      rest={-1}
    >
      {({ beat, playing }) => (
        <>
          {cards.map((card, at) => {
            const working = at === beat;
            return (
              <div
                className={cn(
                  "flex min-w-0 items-center gap-3 rounded-xl bg-card p-3 ring-1 ring-border shadow-sm",
                  card.example && "opacity-75",
                )}
                data-team-card={card.id}
                data-working={working ? "" : undefined}
                key={card.id}
              >
                <DemoFace
                  name={card.name}
                  seed={card.avatarSeed}
                  size={44}
                  state={working && playing ? "working" : "idle"}
                  teamLead={card.isTeamLead}
                />
                <div className="min-w-0 flex-1">
                  <p className="text-sm truncate font-medium">{card.name}</p>
                  <p className="text-xs truncate text-muted-foreground">
                    {card.example
                      ? t("Exemple", "Example")
                      : card.role || t("Prêt", "Ready")}
                  </p>
                </div>
                <span
                  className={cn(
                    "text-xs flex shrink-0 items-center gap-1 text-blue-600 dark:text-blue-400 transition-opacity duration-300",
                    working ? "opacity-100" : "opacity-0",
                  )}
                >
                  <span className="size-1.5 rounded-full bg-blue-500" />
                  {t("Au travail", "Working")}
                </span>
              </div>
            );
          })}
          <div className="flex min-w-0 items-center gap-3 rounded-xl border border-dashed border-foreground/25 p-3">
            <span className="size-11 shrink-0 rounded-xl border border-dashed border-foreground/30" />
            <p className="text-sm truncate font-medium text-foreground/70">
              {t("Votre propre collègue IA", "Your own Bot")}
            </p>
          </div>
        </>
      )}
    </DemoStage>
  );
}
