import { BotOrb } from "@/components/agents/bot-orb";
import type { ColleagueState } from "@/components/agents/colleague-face";

/**
 * La tête d'un collègue IA, la même quel que soit l'habillage choisi. Escouade (#86) : son état et
 * la pastille du chef d'équipe, facultatifs, passent à la tête.
 */
export function AbstractAvatar({
  name,
  seed,
  size = 40,
  state,
  teamLead,
}: {
  name: string;
  seed: string;
  size?: number;
  state?: ColleagueState;
  teamLead?: boolean;
}) {
  return (
    <BotOrb
      name={name}
      seed={seed}
      size={size}
      state={state}
      teamLead={teamLead}
    />
  );
}
