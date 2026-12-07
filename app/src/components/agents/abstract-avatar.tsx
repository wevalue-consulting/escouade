import { BotOrb } from "@/components/agents/bot-orb";
import type { ColleagueState } from "@/components/agents/colleague-face";

/**
 * La tête d'un collègue IA, la même quel que soit l'habillage choisi. Escouade (#86) : son état,
 * facultatif, passe à la tête.
 */
export function AbstractAvatar({
  name,
  seed,
  size = 40,
  state,
}: {
  name: string;
  seed: string;
  size?: number;
  state?: ColleagueState;
}) {
  return <BotOrb name={name} seed={seed} size={size} state={state} />;
}
