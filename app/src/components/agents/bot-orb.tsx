import {
  ColleagueFace,
  type ColleagueState,
} from "@/components/agents/colleague-face";

/**
 * Un collègue IA dessiné partout où OpenBot dessinait son orbe : désormais sa tête animée
 * (`ColleagueFace`, d'après les maquettes d'Escouade). Le nom et la signature sont gardés pour que
 * les écrans hérités n'aient rien à changer.
 *
 * `working` d'OpenBot correspond à « travaille » ; un collègue qui attend une décision de la
 * personne est `waiting`.
 */
export function BotOrb({
  seed,
  name,
  size = 32,
  state = "idle",
}: {
  seed: string;
  name: string;
  size?: number;
  state?: ColleagueState;
}) {
  return <ColleagueFace name={name} seed={seed} size={size} state={state} />;
}
