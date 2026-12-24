import { BotOrb } from "@/components/agents/bot-orb";
import type { ColleagueState } from "@/components/agents/colleague-face";

/**
 * La tête d'un collègue IA, la même quel que soit l'habillage choisi. Escouade (#86) : son état,
 * facultatif, passe à la tête.
 *
 * Escouade (#2128) : partout où elle sert, son nom est écrit à côté. Au repos, elle n'ajoute que ce
 * nom, dit deux fois par un lecteur d'écran (« Courrier Courrier ») : elle est donc cachée. Un état
 * (« au travail ») n'est écrit nulle part ailleurs : elle le dit.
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
  const tete = <BotOrb name={name} seed={seed} size={size} state={state} />;
  if (state !== undefined && state !== "idle") return tete;
  return (
    <span aria-hidden="true" className="contents">
      {tete}
    </span>
  );
}
