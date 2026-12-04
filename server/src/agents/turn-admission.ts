import type { TurnAdmission } from "@openbot/toolkit/ports";
import { headlessTurnRefusal } from "../admin/controls";
import {
  refusDeConsommation,
  TourRefuseParLeBudget,
} from "../consommation/budget";
import { ouvrirChaine } from "./chaine";
import { guardBotTurn } from "./lifecycle";

/**
 * The server's admission for a headless turn: the pause guard, then the enterprise controls.
 *
 * In that order, as the turn runner has always taken them. Both read state this process installs at
 * startup (`configureBotLifecycle`, the enterprise controls), which is why they live here rather than
 * in the turn code.
 */
export const serverTurnAdmission: TurnAdmission = async ({
  ownerUserId,
  agentId,
  threadId,
  signal,
  continuing,
  chain,
}) => {
  // Paused Bots do not start; a pause while running aborts this signal. See agents/lifecycle.ts.
  const admitted = await guardBotTurn({ ownerUserId, agentId, signal });
  // "Use Bots" and the model allowlist, which a browser run meets at the HTTP gate. No headless turn
  // crosses that gate, so every one of them meets the same check here instead.
  const refused = await headlessTurnRefusal({ ownerUserId, agentId, threadId });
  if (refused) {
    const error = new Error(refused);
    error.name = "CapabilityRefusedError";
    throw error;
  }
  // The token budget, by the same function the HTTP gate asks (consommation/budget.ts, #69). A turn
  // that carries on one already admitted (an approval's continuation, a subagent) is not cut.
  const overBudget = await refusDeConsommation({
    personneId: ownerUserId,
    agentId,
    enCours: continuing === true,
  });
  if (overBudget) throw new TourRefuseParLeBudget(overBudget);
  // Escouade (#83) : la chaîne du tour, par la fonction commune aux deux portes d'admission. Un tour
  // qui en porte une la garde ; un tour qui n'en porte pas (routine, point de suivi, tâche,
  // conversation de groupe, suivi programmé) en ouvre une.
  return { signal: admitted, chain: ouvrirChaine(chain) };
};
