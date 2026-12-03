import { BotOrb } from "@/components/agents/bot-orb";

/** La tête d'un collègue IA, la même quel que soit l'habillage choisi. */
export function AbstractAvatar({
  name,
  seed,
  size = 40,
}: {
  name: string;
  seed: string;
  size?: number;
}) {
  return <BotOrb name={name} seed={seed} size={size} />;
}
