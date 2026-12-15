import type { AgentProfile } from "./queries";

/**
 * The sections of the Bots roster, from the visible list (`agentListQueryOptions()`).
 *
 * A Bot appears in exactly one section. A Bot with something waiting on the person — a question, an
 * approval, a stalled hand-off — comes first, under Needs you: that is where the sidebar's badge
 * leads. Then Pinned, where a Team Bot an administrator assigned to the person also sits: it used to
 * be in their sidebar where they could not hide it, and the top of the roster is where that promise
 * now lives. The rest split on `mine`, never on `canManage`, which is true for an administrator on
 * everybody's Bots.
 *
 * Escouade (#1055) : les épinglés suivent l'ordre de la barre de gauche (`barOrder`, les lignes de
 * `GET /api/channels/colleagues`), par dernier message : la personne retrouve ses collègues gardés
 * dans le même ordre aux deux endroits. Un collègue IA que la barre ne liste pas vient après, dans
 * l'ordre de la liste.
 */
export function groupRoster(
  agents: readonly AgentProfile[],
  /** How many things this Bot has waiting on the person. */
  waiting: (agentId: string) => number = () => 0,
  /** Les collègues IA dans l'ordre de la barre de gauche. */
  barOrder: readonly string[] = [],
): {
  needsYou: AgentProfile[];
  pinned: AgentProfile[];
  yours: AgentProfile[];
  shared: AgentProfile[];
} {
  const needsYou = agents.filter((agent) => waiting(agent.id) > 0);
  const quiet = agents.filter((agent) => waiting(agent.id) === 0);
  const isPinned = (agent: AgentProfile) =>
    agent.pinned || agent.assignedToMe === true;
  const rest = quiet.filter((agent) => !isPinned(agent));
  const rank = new Map(barOrder.map((agentId, index) => [agentId, index]));
  const place = (agent: AgentProfile) =>
    rank.get(agent.id) ?? Number.MAX_SAFE_INTEGER;
  return {
    needsYou,
    // Un tri stable : sans place dans la barre, l'ordre de la liste reste.
    pinned: quiet.filter(isPinned).sort((a, b) => place(a) - place(b)),
    yours: rest.filter((agent) => agent.mine),
    shared: rest.filter((agent) => !agent.mine),
  };
}
