/**
 * Whether an approval may be answered with a standing answer: "Always allow here", or "Allow for
 * this conversation".
 *
 * Escouade (#177) : FERMÉ PAR DÉFAUT pour les actions sensibles. Deleting, sending, sharing, posting,
 * paying and changing account settings ask every time (server/src/approvals/policy.ts,
 * `DEFAULT_ACTION_KIND_POLICY`): only Allow once and Deny stay (`closed`). An admin can open a kind
 * for everybody (Admin → Approvals, « Les membres choisissent »); then the person can allow it once,
 * for the conversation, or always, as they can anything else that asks. So does
 * a team rule that asks (Escouade, #132): it beats any standing answer of the person's, which would
 * never take effect. So does a team rule that takes action only if pre-approved (Escouade, #158), on
 * the cards it decides; a personal rule that beats a standing answer, and every card while personal
 * rules are switched off (Escouade, #169).
 *
 * Not one a task started from a check-in raised: those ask before every change whatever the
 * person's rules say (`TASK_ASKS` in server/src/approvals/service.ts), so a standing answer saved from
 * one would be ignored the next time and only mislead.
 *
 * Not a hand-off: the person does that themselves, so there is nothing for the Bot to be allowed.
 *
 * ONE DECLARATION, READ FROM BOTH SIDES, so the two cannot drift apart. The server refuses such an
 * answer (server/src/approvals/store.ts) and leaves the button off a chat card
 * (server/src/delivery/opentag-agent.ts); the browser draws its approval cards from the same answer
 * (app/src/components/approvals).
 */
/**
 * Escouade (#177) : le réglage d'une catégorie d'actions sensibles quand l'administrateur n'en a
 * choisi aucun (`actionKinds` des réglages de l'équipe). « Demander à chaque fois » (`ask`) : la carte
 * est fermée. Lu par le serveur (`closedKind`) et par l'écran Administration → Validations, jamais
 * écrit en base : un réglage choisi par l'administrateur reste le sien. Spec 08, §3.
 */
export const DEFAULT_ACTION_KIND_POLICY = "ask" as const;

export function offersStandingRule(action: {
  policy?: { source: string; behaviour?: string; closed?: boolean } | undefined;
}): boolean {
  const policy = action.policy;
  return (
    policy?.source !== "task" &&
    policy?.closed !== true &&
    policy?.behaviour !== "hand_off"
  );
}
