import {
  auditEventVariant,
  rowIsAuditVariant,
  UNATTENDED_INITIATOR_KINDS,
} from "@openbot/shared/audit-filters";

/**
 * Whether a row in the trail is something this deployment turned away, something that was allowed
 * and then did not happen, or something that went through.
 *
 * THE TWO PLACES THAT DECIDE THIS HAVE TO BE ONE PLACE. The audit page asks the question twice: once
 * to colour and label a row, and once to build the `eventType` list behind the `Blocked` and
 * `Did not happen` saved views. They were two hand-written lists, and they had already drifted — a
 * refusal missing from the first is drawn as "Allowed", a refusal missing from the second is
 * missing from the view somebody clicks to ask what this deployment refused, and neither omission
 * says anything. So the lists live here, the page derives both from them, and a new refusal is added
 * in one place or in none.
 *
 * WHY "ALLOWED" IS THE ONE WRONG ANSWER. The page falls back to it for anything it does not
 * recognise, which is the right default for the many rows that are neither a refusal nor a failure —
 * a credential saved, a component published, a person's role changed. For a refusal it is not a
 * missing label, it is the opposite of what happened, on the screen an administrator opens to find
 * out what happened. A trail that is confidently wrong is worse than a silent one.
 */

/**
 * Refused: this deployment declined, and nothing was attempted.
 *
 * `mcp.callback_refused`, `routines.dispatch_refused` and `session.refused` are here even though no
 * policy judged anybody and, in the last two, no Bot was involved at all. Somebody filtering for
 * "what did this deployment turn away" wants them, and for each of the three this row is the only
 * evidence anywhere that anything was attempted: the wire answers all of them with the same opaque
 * refusal on purpose.
 */
export const REFUSED_EVENT_TYPES = [
  "computer.action_refused",
  "component.refused",
  "component.function_refused",
  "mcp.call_rejected",
  "mcp.callback_refused",
  "routines.dispatch_refused",
  /*
   * A hop one Bot was not allowed to make. `server/src/audit.ts` calls this "the more important of
   * the pair": a hop that happened is visible in the transcript anyway, and a hop that was refused
   * is invisible everywhere else.
   */
  "agent.handoff_refused",
  /**
   * Escouade (#409) : une question qu'auraient lue d'autres personnes que le propriétaire, retenue par
   * le partage privé. Le pendant de `agent.handoff_refused` pour une question.
   */
  "agent.escalation_refused",
  /** An endpoint a stored agent tried to reach and the deployment would not dial. */
  "agent.dial_refused",
  /** A rotation aimed at a key the credential does not belong to, or at a revoked one. */
  "credential.rotation_refused",
  /** A revoked person still holding a bookmark, or an address outside the deployment. */
  "session.refused",
  /** A Bot asked for a computer of its own by somebody without "Isolated Bots", or that has no owner. */
  "bot.isolation_refused",
  /** Un collègue IA à adresse externe demandé ou lancé sans être administrateur. */
  "bot.external_endpoint_refused",
  /** A run that would have sent more tools than its model accepts, never sent to it. */
  "agent.tool_limit_refused",
  /**
   * Escouade (#74) : un consentement refusé parce que le compte rendu par le fournisseur n'est pas
   * celui de la personne, ou qu'il ne dit pas lequel. Rien n'a été rangé dans le coffre.
   */
  "mcp.account_refused",
  /**
   * Escouade (#364) : une action sur un dossier de l'ordinateur de la personne, refusée, inscrite
   * avant d'être celle d'un ordinateur (`configuration.changed`, `legacyFolderAction`). Une variante
   * (`AUDIT_EVENT_VARIANTS`) : dite « Refusé » sur sa ligne, elle manquait à la vue, qui filtre par
   * type.
   */
  "configuration.changed:host_access_refused",
] as const;

/**
 * Did not happen: nothing was refused, and nothing came of it either.
 *
 * Its own family because the difference is what somebody came to the row to find out. A boundary
 * holding and a Bot that was asked and never answered are different faults with different fixes, and
 * only one of them is the deployment working as configured.
 */
export const DID_NOT_HAPPEN_EVENT_TYPES = [
  "computer.action_failed",
  /** A person pressed Stop mid-action: the action did not happen, and nothing broke. */
  "computer.action_stopped",
  /**
   * Escouade (#603) : un tour arrêté, par une personne ou par son délai. Il n'est pas allé au bout,
   * et rien ne l'a refusé.
   */
  "agent.turn_stopped",
  "agent.stream_stalled",
  /** A hop that was accepted, ran out of attempts, and never became the other Bot's turn. */
  "agent.handoff_failed",
  /** A question that reached nobody: the Bot stopped, and the person was never asked. */
  "agent.escalation_failed",
  /**
   * Escouade (#152) : une consultation lancée dont le collègue consulté n'a pas rendu de réponse
   * (délai, quota, erreur, arrêt avant une lecture à valider ou avec le tour qui consultait). Rien ne
   * l'a refusée, et elle n'a rien donné.
   */
  "agent.consultation_failed",
  /*
   * A tool call this deployment permitted and the vendor did not complete.
   *
   * The direct sibling of `computer.action_failed`, written by the same decide-record-then-act
   * order on the other acting surface: `callTool` writes the decision row first, attempts the
   * call, and then writes this instead of `mcp.call_succeeded` when the vendor answers `isError`
   * or the attempt throws. Every failure of a per-person connector lands here — no connection for
   * the asker, a refresh token the vendor stopped accepting, an API not enabled for the project —
   * which makes it the row somebody most often comes to this page to find, and it was the one row
   * of the family drawn in the same muted colour as a call that worked.
   */
  "mcp.call_failed",
  /*
   * A component's read that was granted and then broke.
   *
   * `server/src/audit.ts` says this one is "deliberately not a refusal", and that is right: nothing
   * was forbidden. But it is not an allowance either. The row exists precisely because the read did
   * not happen, and the page already labels it "Could not be read" while colouring it as though it
   * had been.
   */
  "component.function_failed",
  /*
   * Escouade (#313) : le jeton d'un consentement refusé que la révocation n'a pas retiré chez le
   * fournisseur (échec, ou pas de point de révocation), ou, depuis #341, qu'elle n'a pas demandé à
   * retirer parce que le compte n'a pas été nommé. Le refus a tenu, mais la révocation n'a pas eu
   * lieu : « Autorisé » dirait que le jeton n'est plus valable.
   */
  "mcp.refused_grant_left_live",
  /*
   * Escouade (#341) : un consentement annulé que le fournisseur a quand même accordé, et dont
   * l'accès est resté valable chez lui. Dessiné « Autorisé », il disait le retrait fait.
   */
  "mcp.cancelled_grant_left_live",
  /*
   * Escouade (#341) : un consentement dont le rangement n'est pas confirmé, et dont le jeton n'est
   * pas révoqué. La personne a vu un échec ; le jeton, lui, reste valable chez le fournisseur.
   */
  "mcp.unrecorded_grant_left_live",
  /*
   * Escouade (#354) : à une reconnexion, l'ancien jeton qui reste valable chez le fournisseur parce
   * que la révocation tentée a échoué, ou qu'il ne s'est pas déchiffré. La nouvelle connexion tient ;
   * l'ancien jeton n'a pas été retiré. Pas `mcp.replaced_grant_kept`, l'ancien jeton laissé en place
   * par construction (arbitrage du pilote) : rien à traiter, la vue ne montre que ce qui l'est.
   */
  "mcp.replaced_grant_left_live",
  /*
   * Escouade (#364) : à une reconnexion, une révocation de l'ancien jeton demandée qui n'a laissé
   * aucune issue au registre (un serveur arrêté entre le rangement et la révocation). L'ancien jeton a
   * pu rester valable : à traiter comme un échec, dite « Sans issue connue » sur sa ligne.
   */
  "mcp.replaced_grant_unsettled",
  /*
   * Escouade (#341, #354) : une déconnexion dont la révocation chez le fournisseur a échoué
   * (`revocationFailure`, #75). Escouade ne détient plus le jeton, mais il reste valable chez le
   * fournisseur. Une variante, pas un type (`AUDIT_EVENT_VARIANTS`, `shared/audit-filters.ts`) : le
   * même type dit aussi une déconnexion révoquée, ou sans révocation demandée. La vue « Sans suite »
   * et le résultat « Non abouti » la demandent au serveur avec les types ; avant #354, ils filtraient
   * par type seulement, et la ligne, dite « Non abouti », manquait à la vue.
   */
  "mcp.account_disconnected:revocation_failed",
  /*
   * Escouade (#464) : de même quand un administrateur révoque au coffre le jeton d'une personne pour
   * un connecteur OAuth (Identifiants › Révoquer) et que le fournisseur n'a pas révoqué le sien.
   */
  "credential.revoked:revocation_failed",
  /*
   * Escouade (#364) : une action sur un dossier de l'ordinateur de la personne, échouée ou arrêtée,
   * inscrite avant d'être celle d'un ordinateur (`configuration.changed`). Une variante, comme la
   * précédente : dite « Non abouti » sur sa ligne, elle manquait à la vue.
   */
  "configuration.changed:host_access_did_not_happen",
  /*
   * Escouade (#375, arbitrage du pilote) : la reprise d'une décision close parce que sa demande
   * n'existe plus (la personne a été supprimée entre la décision et la reprise). Rien n'a été fait ni
   * repris, et la décision pouvait être un refus : lue par défaut, la ligne disait « Autorisé ».
   */
  "approval.resume_closed",
  /*
   * Escouade (#597) : la clôture des demandes qu'un don rend sans objet, en échec. Le don tient ; les
   * demandes, elles, sont restées en attente.
   */
  "app_access.satisfy_failed",
] as const;

/**
 * Every row about one action a Bot took on its computer, whatever became of it.
 *
 * The Computer actions view used to ask for `computer.action_allowed` alone, so a refused, failed or
 * stopped action was missing from the one view named for them, and the actions that remained all
 * read as allowed.
 *
 * Escouade (#364) : et les actions sur un dossier de l'ordinateur de la personne inscrites avant
 * d'être celles d'un ordinateur, toutes (`configuration.changed:host_access`). Leurs deux variantes
 * « Refusé » et « Non abouti » y sont aussi : le résultat choisi sur cette vue croise les listes nom
 * par nom (`withFilters`), et « Actions sur ordinateur » avec « Refusé » doit garder les anciennes.
 */
export const COMPUTER_ACTION_EVENT_TYPES = [
  "computer.action_allowed",
  "computer.action_refused",
  "computer.action_failed",
  "computer.action_stopped",
  "configuration.changed:host_access",
  "configuration.changed:host_access_refused",
  "configuration.changed:host_access_did_not_happen",
] as const;

/**
 * OpenBot's own working, which the personal edition's Activity leaves out, and the rule that draws an
 * action once. Shared with the server, whose Activity report counts what this page shows.
 */
export {
  CALLS_RECORDED_AS_CHANGES,
  OPENBOT_WORKING_EVENT_TYPES,
  oneRowPerAction,
} from "@openbot/shared/activity-rows";

export type AuditOutcome = "refused" | "did-not-happen" | "allowed";

const REFUSED = new Set<string>(REFUSED_EVENT_TYPES);
const DID_NOT_HAPPEN = new Set<string>(DID_NOT_HAPPEN_EVENT_TYPES);
/** Escouade (#354, #364) : les variantes des deux listes, que le payload de la ligne distingue. */
const REFUSED_VARIANTS = REFUSED_EVENT_TYPES.filter(
  (name) => auditEventVariant(name) !== undefined,
);
const DID_NOT_HAPPEN_VARIANTS = DID_NOT_HAPPEN_EVENT_TYPES.filter(
  (name) => auditEventVariant(name) !== undefined,
);

type Row = { eventType: string; payload?: Record<string, unknown> };

/**
 * What kind of thing this row is, for the label and the colour it is drawn in.
 *
 * Mostly its type. The two approval rows are the exception, because one type covers every answer:
 * `approval.person_decided` is a person allowing or denying, and `approval.evaluated` is the gate
 * allowing, asking or refusing. Read by type alone, a denial was drawn as "Allowed". They stay out of
 * the Blocked view, whose list is by type; the action a denial stopped is there as its own row.
 *
 * Escouade (#364, tranché) : elles restent hors de « Refusés », alors qu'une variante saurait les y
 * mettre. L'action qu'un refus arrête écrit sa propre ligne de refus (`computer.action_refused`,
 * `mcp.call_rejected`, avec `refusal`), dans la vue : y mettre aussi la décision montrerait chaque
 * refus deux fois. Un passage de relais aussi, depuis #394 : `agent.handoff_refused`, avec `reason:
 * person_declined` (refusé à la carte) ou `approval` (refusé à la porte : déjà refusé dans la
 * conversation, ou le même relais attend déjà la personne), écrit par `handoff-tool.ts`.
 *
 * Escouade (#341, #354) : `mcp.account_disconnected` aussi. Le même type dit une déconnexion dont la
 * révocation chez le fournisseur a abouti, n'a pas été demandée, ou a échoué. Seul l'échec
 * (`revocationFailure`, #75) est « Non abouti » : Escouade ne détient plus le jeton, mais il reste
 * valable chez le fournisseur. Un `vendorRevocationRequested` faux sans `revocationFailure` (aucun
 * point de révocation, ou rien à retirer chez le courtier) n'est pas un échec. C'est une variante de
 * la liste (`mcp.account_disconnected:revocation_failed`), lue par le même critère que le serveur
 * (`rowIsAuditVariant`) : la vue « Sans suite » la montre donc aussi.
 */
export function outcomeOf(row: string | Row): AuditOutcome {
  const { eventType, payload } =
    typeof row === "string" ? { eventType: row, payload: undefined } : row;
  if (REFUSED.has(eventType)) return "refused";
  if (DID_NOT_HAPPEN.has(eventType)) return "did-not-happen";
  /*
   * A folder action recorded before it was a computer's says how it went in its payload. Escouade
   * (#364) : lue par les variantes des listes (`configuration.changed:host_access_refused`, `…_did_not_happen`),
   * le critère même du serveur : la ligne dite « Refusé » ou « Non abouti » est dans la vue.
   */
  if (
    REFUSED_VARIANTS.some((name) =>
      rowIsAuditVariant(name, { eventType, payload }),
    )
  )
    return "refused";
  if (
    DID_NOT_HAPPEN_VARIANTS.some((name) =>
      rowIsAuditVariant(name, { eventType, payload }),
    )
  )
    return "did-not-happen";
  if (eventType === "approval.person_decided" && payload?.decision === "deny")
    return "refused";
  if (
    eventType === "approval.evaluated" &&
    (payload?.outcome as { behaviour?: unknown } | undefined)?.behaviour ===
      "deny"
  )
    return "refused";
  return "allowed";
}

/** The `eventType` query one of the saved views filters by. */
export function eventTypeFilter(
  types: readonly string[],
): `?eventType=${string}` {
  return `?eventType=${types.join(",")}`;
}

/**
 * Escouade (#354) : la requête de la vue « Sans suite » de la page du registre, telle que le serveur
 * la reçoit. Exportée pour que le test du serveur (`audit-sans-suite.integration.test.ts`) lui envoie
 * celle-ci, et non une copie.
 */
export const DID_NOT_HAPPEN_VIEW = eventTypeFilter(DID_NOT_HAPPEN_EVENT_TYPES);

/**
 * Escouade (#364) : les requêtes des vues « Refusés » et « Actions sur ordinateur », exportées pour la
 * même raison : `audit-anciennes-actions-dossier.integration.test.ts` les envoie telles quelles.
 */
export const REFUSED_VIEW = eventTypeFilter(REFUSED_EVENT_TYPES);
export const COMPUTER_ACTIONS_VIEW = eventTypeFilter(
  COMPUTER_ACTION_EVENT_TYPES,
);

/**
 * Escouade (#945) : la requête de la vue « Sans témoin », bâtie sur la liste que lisent aussi la
 * couleur de la colonne « Lancé par » et la consigne d'une question au registre
 * (`UNATTENDED_INITIATOR_KINDS`). Écrite à la main, elle oubliait la consultation entre collègues
 * IA, que la couleur comptait déjà.
 */
export const NOBODY_WATCHING_VIEW: `?initiatorKind=${string}` = `?initiatorKind=${UNATTENDED_INITIATOR_KINDS.join(",")}`;
