import { createHash } from "node:crypto";
import { type PersonError, personError } from "@openbot/shared/person-messages";
import { currentApprovalContext } from "@openbot/toolkit/continuation";
import type { AuditInitiator } from "@openbot/toolkit/initiator";
import {
  and,
  desc,
  eq,
  getTableColumns,
  gt,
  inArray,
  isNull,
  lt,
  ne,
  notInArray,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { chaineCourante, estUneChaine } from "./agents/chaine";
import {
  actorCondition,
  appCondition,
  chaineCondition,
  effectCondition,
  eventTypeCondition,
  intentCondition,
  notEventTypeCondition,
  ruleCondition,
  toolCondition,
} from "./audit-filters";
import { withoutPrivateShareText } from "./audit-partage-prive";
import { sansSecretEnClair } from "./audit-secrets-masques";
import { apresValidation } from "./db/apres-validation";
import type { Database } from "./db/client";
import { reasonWithoutStatement } from "./db/query-failure";
import { auditEvents } from "./db/schema";
import { parsePageLimit } from "./paging";

const sensitiveKeys = new Set([
  "access_token",
  "accesstoken",
  "api_key",
  "apikey",
  "authorization",
  "client_secret",
  "clientsecret",
  "content",
  "credential",
  "credentials",
  "document_content",
  "documentcontent",
  "encrypted_value",
  "encryptedvalue",
  "id_token",
  "idtoken",
  "password",
  "prompt",
  "refresh_token",
  "refreshtoken",
  "result",
  "secret",
  "secrets",
  "token",
  "tokens",
  "tool_arguments",
  "toolarguments",
  "tool_result",
  "toolresult",
]);

export const auditEventTypes = [
  "configuration.changed",
  "credential.created",
  "credential.rotated",
  /**
   * A rotation the vault refused, and why.
   *
   * Recorded because the refusals are the interesting ones. A rotation aimed at a key other than the
   * one the credential belongs to, or at a credential already revoked, is either a caller with a bug
   * or somebody trying to retire a key they were not asked to retire, and neither left a trace while
   * only the successes were written.
   */
  "credential.rotation_refused",
  /*
   * A credential an administrator revoked in the vault (Credentials › Revoke).
   *
   * Escouade (#464) : quand c'est le jeton d'une personne pour un connecteur OAuth du catalogue
   * (`mcp_user_token`), il est d'abord révoqué chez le fournisseur, avec la règle de la déconnexion
   * (borné à 10 s, sans redirection, sans bloquer), et la ligne porte `kind`, `server`, `owner` (la
   * personne) et ce que le fournisseur a répondu : `vendorRevocationRequested`, et `revocationFailure`
   * en un mot sur un échec, que la page du registre dit « Non abouti »
   * (`credential.revoked:revocation_failed`). Jamais le jeton ni l'adresse de révocation.
   */
  "credential.revoked",
  /**
   * Which coworker an untagged message was routed to, and why.
   *
   * A channel is pinned to one coworker before its first turn, so when the person did not name one
   * with `@`, something chooses. This is that choice, made visible: the row names the coworker it
   * went to, whether it was an inferred match or the default it fell back to, and the coworkers it
   * chose between. The message itself is not here (the payload redaction drops it either way) — a
   * routing decision is a fact about where a conversation went, not a copy of what was said.
   */
  "channel.routed",
  "delivery.received",
  "delivery.sent",
  "delivery.opted_out",
  "delivery.failed",
  /**
   * A channel was removed from every member's roster, and by whom.
   *
   * The removal is soft, so the row and its thread survive and `channels.deleted_at` records that it
   * happened. What it cannot record is who did it: a timestamp answers "when did that conversation
   * disappear" and not "who ended it for everybody in it", which is the half somebody asks about.
   * `payload.mechanism` names how, so a later hard delete is distinguishable from this one.
   */
  "channel.deleted",
  /**
   * An address this deployment declined to dial for a Bot, and why.
   *
   * The stored endpoint is re-checked on the way out of every run, and so is each address it
   * redirects to. When one of those is refused the run fails and the person sees why, which is the
   * whole of what anybody learns without this row.
   *
   * That is the wrong shape for the thing worth knowing. A registration is one person at one moment;
   * a stored agent quietly beginning to redirect somewhere it should not is a fact about an endpoint,
   * happening on every run, with nobody watching. It reads as an agent being flaky until somebody can
   * count it. The row names the address and the reason, so a reader can tell an agent that moved from
   * one aimed at the metadata endpoint.
   */
  "agent.dial_refused",
  /**
   * A Bot's stream stopped producing anything and the turn was ended for it.
   *
   * Recorded because a Bot is somebody else's infrastructure and this is the failure it has that
   * nothing else in the trail can show. Every other row here is something that happened; this one is
   * the absence of anything happening, which leaves no trace of its own.
   *
   * It is also the sort of thing nobody notices is happening repeatedly. One hung turn reads as a
   * bad afternoon and gets a shrug; the same Bot hanging twice a day for a month is a fact about an
   * endpoint, and it only becomes visible when somebody can count it. The row names the Bot, how
   * long its stream was silent, and how many chunks it managed first, so a reader can tell an
   * endpoint that dies mid-answer from one that never answers at all.
   */
  "agent.stream_stalled",
  /**
   * A built-in Bot's run refused before its model call, because it would have sent more tools than
   * the model accepts in one request (Chat Completions: 128).
   *
   * The person is told in the run; this is for the admin, who is the one who can fix it and the one
   * who would otherwise never hear of it. Rare since tool search: an app's tools wait behind a
   * search and are not counted, so this fires only when what a Bot needs on every step is itself
   * past the limit. Payload: `bot`, `tools` (what the run would have sent, including the runtime's
   * and the client's own), `limit`, `provider`.
   */
  "agent.tool_limit_refused",
  /*
   * Escouade (#603) : un tour sans navigateur arrêté, par une personne (son Stop) ou par son délai,
   * et que personne ne relance : une tâche, une reprise après validation, la réponse à une question,
   * une reprise après une connexion à un site (#1856) ou une aide dans le navigateur (#1868), ou une
   * routine. Cible `agent` (le collègue IA), sur la personne du tour ; sans initiateur pour le Stop d'une
   * personne, le déploiement pour le délai. `payload` : `bot`, `stoppedBy` (`person` ou `deadline`), `work` (`task`,
   * `approval_resume`, `question_response`, `sign_in_resume`, `computer_help_resume`, `routine`),
   * `thread`, et `ref`, l'identifiant du travail. Rien de ce que le tour disait ou faisait.
   */
  "agent.turn_stopped",
  /*
   * Which of a Bot's tools were put in front of the model for one run, and why those.
   *
   * Discovery, recorded as its own fact, because a run is now offered a subset of what the Bot holds
   * and every other row here answers a question about a call that happened. This one answers "why
   * did it call that", and its harder twin, "why did it not call anything" — a Bot that had the
   * right tool granted, was not offered it, and answered from memory leaves no other trace at all.
   * Without this row that failure is indistinguishable from a model that simply chose badly.
   *
   * DISCOVERY IS NOT PERMISSION, and the row is not an authorization record. Everything named here
   * was already granted; being offered is what changed. A tool still goes through the grant, the
   * policy and `mcp.call_succeeded` or `mcp.call_rejected` before anything happens, so this row
   * never appears in place of one of those, only before it.
   *
   * `reason` is the part worth reading. It separates a deployment that narrowed from one that never
   * declared anything and one whose selector was unreachable, which look identical from outside.
   */
  "mcp.tools_discovered",
  "mcp.call_succeeded",
  "mcp.call_rejected",
  /*
   * A call this deployment permitted and the vendor did not complete.
   *
   * The third outcome, and the one the trail was missing. `call_rejected` is this deployment
   * declining; `call_succeeded` is a vendor answering. Between them sits a call that passed every
   * check here and then failed out there — a credential the vendor would not take, an API not
   * enabled, a timeout — and without a row of its own it was invisible.
   *
   * Worse than invisible. `call_succeeded` used to be written before the network call rather than
   * after, so a call that died at the vendor left a row saying it had succeeded, and the Admin page
   * agreed. That is the one shape of audit bug worth going out of the way to avoid: a trail that is
   * confidently wrong is more dangerous than one that is silent, because it is used to rule things
   * out.
   */
  "mcp.call_failed",
  /*
   * Something presenting itself as a Bot asked to spend a grant and was turned away at the door.
   *
   * The fourth outcome, and the only one that used to leave nothing behind. The three above are all
   * written inside `callTool`, which is reached only after the caller has proved which Bot it is.
   * A caller that fails THAT check never reaches `callTool`, so a refused callback was invisible:
   * no row, no log, nothing to count.
   *
   * Which made the most confusing failure in the product completely silent. A Bot holding a stale
   * token — the deployment's secret rotated, a container not recreated with it — has every call
   * rejected at this line, returns nothing to its own model, and the model tells the person "no
   * files were found". A false negative, delivered as an answer, about a Drive that has the files.
   * Every place a person would look to check agreed that nothing had happened.
   *
   * It is a security row as much as a diagnostic one. This endpoint is how a Bot spends grants, and
   * an unauthenticated caller probing it generated no evidence at all.
   *
   * The row deliberately does NOT name a Bot or an actor. Both arrive in the credential that just
   * failed to verify, so writing them down would be recording an unproven claim in the one place
   * that is supposed to be believed. What is recorded is what is known: that a call was attempted,
   * which tool it named, and why it was refused.
   */
  "mcp.callback_refused",
  /*
   * An administrator registered this deployment's OAuth client with a vendor.
   *
   * Recorded because it decides what every subsequent consent screen belongs to. If a client is
   * replaced, every person who connects afterwards is granting access to a different registration,
   * and the row is what lets somebody reading the trail line a connection up against the client that
   * was current when it was made. The client id, never the secret.
   */
  "mcp.oauth_client_registered",
  /** A Connect attempt could not read the deployment's client. No credential or raw fault is recorded. */
  "mcp.oauth_client_read_failed",
  /*
   * One person's brokered account was exercised with a real call, to see whether it is really there.
   *
   * THE ONE EXECUTION OF AN APP'S OWN ACTION THAT HAPPENS OUTSIDE `callTool`, which is why it is
   * written down on its own instead of joining the `mcp.call_*` family. Everything that surrounds a
   * vendor call on the ordinary path is absent from this one: no grant is consulted, no policy is
   * evaluated, no arguments are inspected, and no `mcp.call_succeeded`, `mcp.call_rejected` or
   * `mcp.call_failed` row is left behind it. An action ran at a vendor and the trail's tool-call
   * family says nothing about it, so this row is the whole of what is recorded.
   *
   * WHAT MAKES THAT SAFE IS THE SHAPE OF THE CALL RATHER THAN ANYBODY'S CARE. The action is fixed:
   * the adapter picks it out of the metadata this deployment already recorded for the app, not out
   * of anything a caller sent; it is sent with no arguments at all, so there is nothing for content
   * inspection to have missed; and the only two callers are the connect step and a person
   * re-checking their own connection. Those three properties are the protection. A later change
   * that let the action, the arguments or the callers vary would not be loosening a check that is
   * merely skipped here — it would be removing the reason the check can be skipped at all, and the
   * one call in this deployment that reaches a vendor unexamined would start taking instructions.
   *
   * THE ROW NAMES A PERSON AND HAS NO BOT IN IT, which is not new on this trail and must not be
   * read as such. `mcp.callback_refused` deliberately names none, and `mcp.account_connected` and
   * `mcp.account_disconnected` are both filed against the person whose account it was, so code that
   * reads a Bot out of every `mcp.*` payload was already wrong before this row existed. What IS new
   * is a vendor action with no `mcp.call_*` row beside it: anybody reconciling this trail against
   * an app's own logs has a call here to account for that the tool-call rows will never mention.
   * Borrowing a Bot to make the row look uniform with its neighbours would answer that by lying —
   * a call somebody made about their own account, filed against a Bot that never ran, is the
   * confidently wrong kind of entry that `mcp.call_failed` exists to keep off this trail.
   */
  "mcp.connection_verified",
  /*
   * One person connected their own account to one server.
   *
   * Its own row rather than a credential event, because what happened is not "a secret was stored" —
   * it is a person granting a deployment continuing access to their documents, which is the kind of
   * thing they are entitled to see a record of. Carries the scope the vendor actually granted.
   */
  "mcp.account_connected",
  /** A vendor authorization answer could not be reconciled with its pending attempt. */
  "mcp.authorization_unreconciled",
  /*
   * Escouade (#74) : un consentement refusé au retour, parce que le compte rendu par le fournisseur
   * n'est pas celui de la personne d'Escouade (`reason: another_account`) ou qu'il n'a pas pu être
   * comparé (`account_unknown` : le fournisseur ne l'a pas dit, ou l'adresse de la personne manque ou
   * ne se lit pas). Rien n'est rangé. Ni l'adresse de l'autre compte ni un jeton.
   */
  "mcp.account_refused",
  /*
   * Escouade (#313) : le jeton d'un consentement refusé parce que le fournisseur a nommé un autre
   * compte (`mcp.account_refused`, `another_account`), révoqué chez le fournisseur sans être attendu,
   * en parallèle de la redirection : il a répondu 200 (RFC 7009). Payload `actor`, `server`. Jamais
   * le jeton.
   */
  "mcp.refused_grant_revoked",
  /*
   * Escouade (#313) : le jeton d'un consentement refusé, LAISSÉ VALABLE chez le fournisseur jusqu'à
   * son expiration. `why` dit pourquoi, en un mot :
   * - la révocation a échoué (`status_400`, `timeout`, `redirect`, `unreachable`), ou ce fournisseur
   *   n'a pas de point de révocation connu (`no_revocation_url` : Docs et Fichiers sans
   *   `LASUITE_OIDC_REVOCATION_URL`) ;
   * - #341 : `account_unknown`, le compte n'a pas été nommé et la révocation n'est pas demandée. Ce
   *   compte peut être celui de la personne, et révoquer ferait tomber sa propre connexion.
   * Le refus, lui, tient : rien n'est rangé. Jamais le jeton ni la réponse du fournisseur.
   */
  "mcp.refused_grant_left_live",
  /*
   * Escouade (#341) : un consentement accepté au retour dont le rangement n'est pas confirmé
   * (`recordConnection` a levé : le coffre, ou l'inscription de `mcp.account_connected`). La personne
   * a vu un échec. Le jeton n'est PAS révoqué : le compte était le sien, ou n'est pas vérifié
   * (Microsoft 365), et révoquer ferait tomber sa connexion déjà rangée. Il reste valable chez le
   * fournisseur : rangé quand même si seule l'inscription a échoué, sinon rangé nulle part jusqu'à son
   * expiration. Payload `actor`, `server`. Jamais le jeton ni l'erreur.
   */
  "mcp.unrecorded_grant_left_live",
  /*
   * Escouade (#354) : à une reconnexion, l'ancien jeton de rafraîchissement, que le nouveau a
   * remplacé dans le coffre, révoqué chez le fournisseur sans être attendu, en parallèle de la
   * redirection : il a répondu 200 (RFC 7009). Seulement quand le révoquer ne coupe pas la nouvelle
   * connexion (`replacedGrantFate`) : jamais chez Google, ni chez Notion tant que la portée de sa
   * révocation n'est pas vérifiée, et chez Keycloak seulement quand les deux jetons viennent de deux
   * sessions SSO distinctes. Payload `actor`, `server`. Jamais le jeton.
   */
  "mcp.replaced_grant_revoked",
  /*
   * Escouade (#354) : à une reconnexion, l'ancien jeton LAISSÉ VALABLE chez le fournisseur parce que
   * quelque chose a manqué, ce qu'un administrateur peut traiter : la révocation tentée a échoué
   * (`why` : `status_400`, `timeout`, `redirect`, `unreachable`), ou l'ancien jeton ne s'est pas
   * déchiffré (`unreadable`, une anomalie). La nouvelle connexion, elle, tient. « Non abouti », dans
   * la vue « Sans suite ». Jamais le jeton ni la réponse du fournisseur.
   */
  "mcp.replaced_grant_left_live",
  /*
   * Escouade (#354, arbitrage du pilote) : à une reconnexion, l'ancien jeton laissé en place PAR
   * CONSTRUCTION : la révocation n'est pas demandée parce qu'elle pourrait couper une connexion que
   * la personne n'a pas retirée. `why` : `shared_session` (Docs ou Fichiers, l'autre connexion de la
   * personne vient de la session de l'ancien jeton), `session_unknown` (un jeton qui ne dit pas sa
   * session, comme tous ceux de ProConnect), `reach_unverified` (Notion : que révoquer l'ancien jeton
   * ne coupe pas la nouvelle connexion est déduit, pas vérifié), `reach_unknown` (un connecteur dont
   * la portée d'une révocation n'est pas connue). Écrit au registre, mais ni « Non abouti » ni dans
   * « Sans suite » :
   * rien à traiter, et ProConnect en écrirait une à chaque reconnexion de Docs. Quand l'ancien jeton
   * suit la nouvelle connexion (`same_grant`, `same_session`, `same_token`), ou qu'il n'y a pas de
   * point de révocation (`no_revocation_url`), seule la ligne `mcp.account_connected` le dit
   * (`previousGrant`). Payload `actor`, `server`, `why`.
   */
  "mcp.replaced_grant_kept",
  /*
   * Escouade (#364) : à une reconnexion, une révocation de l'ancien jeton demandée
   * (`mcp.account_connected` avec `previousGrant: revocation_requested`) qui n'a laissé aucune
   * issue au registre cinq minutes après : un serveur arrêté entre le rangement et la révocation, ou
   * une issue que le registre n'a pas pu écrire. Écrite par le balayage
   * (`settleUnfinishedRevocations`), une fois par ligne de connexion. « Non abouti », vue « Sans
   * suite » : l'ancien jeton a pu être révoqué ou non, et peut rester valable chez le fournisseur.
   * Payload `actor`, `server`, `why: interrupted`, `connection` (la ligne de la connexion),
   * `connectedAt`, et `settlement` quand la ligne de la connexion en porte un. Les lignes d'issue
   * d'une révocation demandée (`mcp.replaced_grant_revoked`, `…_left_live`) portent aussi ce
   * `settlement` depuis #364.
   */
  "mcp.replaced_grant_unsettled",
  /*
   * One person's connector access retired, by them or on their behalf.
   *
   * The counterpart to the row above, and the one an auditor reaches for when asked "what happened to
   * their access". `reason` distinguishes somebody disconnecting their own account from an
   * administrator removing them, because those are the same effect and very different events.
   *
   * `vendorRevocationRequested` says whether the grant at the vendor was asked to be withdrawn as
   * well. It is false for every credential this deployment holds in its own vault: removing
   * somebody stops us holding a usable secret, and the grant at Google outlives it until it is
   * revoked there, which nothing on that path asks for. It is true for a brokered account whose
   * withdrawal Composio accepted — accepted rather than completed, because the upstream revocation
   * runs as a background job with no supported way to poll it, which is why the field is named for
   * the ask. Recorded rather than glossed, because a row that implied otherwise would be worse
   * than no row, and this field once did exactly that: it was called `vendorRevoked` and said true
   * while the grant at Google stood untouched.
   *
   * Escouade (#75, #341) : une exception au « false » du coffre. Le jeton d'une personne est révoqué
   * chez le fournisseur quand Escouade connaît son point de révocation : Docs et Fichiers quand
   * l'exploitant a écrit `LASUITE_OIDC_REVOCATION_URL` (RFC 7009), Google Drive et Notion à l'adresse
   * du catalogue. Le champ est alors vrai sur un 200 du fournisseur. Un échec reste `false`, avec
   * `revocationFailure` (un mot : `status_503`, `timeout`, `no_client`…), jamais le jeton ni la
   * réponse, et la page du registre le dit « Non abouti » : le jeton reste valable chez le fournisseur.
   *
   * Escouade (#75) : une personne qui déconnecte elle-même un connecteur OAuth du catalogue écrit
   * cette ligne avec `reason: "self"`, elle-même pour auteur (`actorUserId`, `actor`) et pour
   * propriétaire (`owner`). Le jeton est révoqué chez le fournisseur dans les mêmes cas, puis effacé
   * du coffre même quand la révocation échoue. Sans point de révocation (Microsoft 365, Docs et
   * Fichiers sans la variable), `false` sans `revocationFailure` : ce n'est pas un échec.
   *
   * Escouade (#464) : une connexion qui ne désignait plus qu'un jeton déjà révoqué au coffre (par un
   * `invalid_grant`, ou par un administrateur dans Identifiants, qui depuis #464 a alors demandé
   * lui-même la révocation chez le fournisseur, `credential.revoked`) est effacée sans rien
   * demander : `false`,
   * avec `revocationSkipped: "vault_revoked"`, ce qui en dit la raison.
   */
  "mcp.account_disconnected",
  /*
   * One person retracted their own pending per-action authorization before it completed.
   *
   * The counterpart of `mcp.account_connected` on the same lifecycle: that row is the attempt
   * ending in a yes, this one is the person deliberately ending it themselves. Without it, pressing
   * Cancel deleted the attempt and nothing recorded who withdrew what — on a lifecycle whose whole
   * point is that consent is attributable. Filed under the app's slug, as its two siblings are.
   *
   * NEVER THE CONSENT URL AND NEVER THE VENDOR'S HANDLE FOR THE FLOW: the first is a bearer
   * capability, and neither is in the payload. `minted` says only whether a flow had been started at
   * the vendor at all, which is the one fact about it a reader of the trail needs.
   */
  "mcp.authorization_cancelled",
  /*
   * A cancelled per-action consent completed at the vendor anyway, and its grant was LEFT LIVE
   * there: withdrawing it would have ended more than the cancelled consent — on Arcade a revoke ends
   * the whole `(identity, auth provider)` connection, which the account already held for this app or
   * shares with a sibling — or the withdrawal was asked and not confirmed. `why` says which. Calls
   * are gated by the vendor's own authorization, so a Bot
   * may still take the cancelled action — for a Shared app, as the team. Filed beside
   * `mcp.authorization_cancelled` so the trail does not read as a clean withdrawal. `why` is this
   * deployment's own phrase; nothing of the vendor's and no handle for the flow is in the payload.
   */
  "mcp.cancelled_grant_left_live",
  // An administrator switched a brokered app between each person's account and one shared account.
  "mcp.account_mode_changed",
  // A Bot's use of a Shared app needs an administrator's approval: filed by a refused call or by the
  // Bot's owner.
  "shared_use.requested",
  // An administrator answered a request to use a Shared app through a Bot.
  "shared_use.approved",
  // An administrator answered a request to use a Shared app through a Bot.
  "shared_use.declined",
  /*
   * A Bot's owner gave it a Shared app whose rule lets owners decide, and that set who may use the
   * team account through the Bot (`approved_as = owner`); and that audience withdrawn, because the
   * owner took the app back or an administrator stopped letting owners decide. Target the app;
   * payload `bot`, `server`, and the `audience` set or `why` it went.
   */
  "shared_use.owner_approved",
  "shared_use.owner_withdrawn",
  /*
   * A person asking an administrator to switch a work app on, grant it to a Bot, or connect a
   * Shared app's team account (`app_access_requests`), and what became of it: cancelled by the
   * person, approved or dismissed by an administrator, or refused — a request that could not be
   * filed, or an approval that could not be carried out. Target the app key; payload `request`,
   * `app`, `bot`, `kind`, and for a refusal `reason`.
   */
  "app_access.requested",
  "app_access.cancelled",
  "app_access.approved",
  "app_access.dismissed",
  "app_access.refused",
  /*
   * Escouade (#561) : une demande en attente fermée sans qu'on la valide, parce que le collègue IA
   * qu'elle nomme tenait déjà l'application qu'elle demande, donnée pour la demande d'une autre
   * personne, depuis la page de l'application, par son propriétaire, ou d'office (#657 : Routines,
   * et dans l'édition personnelle chaque application, `personal-defaults.ts`) (`SATISFIED_BY`,
   * `plugins/app-access.ts`). Rien n'est donné par cette ligne : le don a la sienne. Escouade
   * (#597) : la clôture est celle du déploiement (`initiator` `deployment`, sans acteur), et le don
   * qui l'a précédée est cité dans `after` (`SettleCause` : qui, par où, quelle application, quelles
   * actions, quelle demande validée ; `via` `defaults` pour un don d'office). Cible la clé de
   * l'application ; charge `request`, `app`, `bot`, `kind`, `requestedBy`, `after`, et `held`, les
   * lectures et les écritures que le collègue IA tient de l'application de la demande.
   */
  "app_access.satisfied",
  /*
   * Escouade (#597) : la clôture des demandes satisfaites a échoué après un don. Le don est fait,
   * répondu et inscrit ; les demandes qu'elle n'a pas closes restent en attente, et le prochain don
   * ou la prochaine validation sur ce collègue IA les reprend. Une demande est close avant sa ligne
   * `app_access.satisfied` : si cette inscription échoue, cette seule demande reste close sans elle. Lancée par le déploiement, sans acteur. Cible
   * l'application donnée ; charge `bot`, `after` (le don, comme `app_access.satisfied`) et `error`,
   * le nom de l'erreur seul, jamais son message, qui peut porter des lignes de la base.
   */
  "app_access.satisfy_failed",
  /*
   * A Bot's owner giving one of their own apps to their own Bot, or taking it back, without an
   * administrator (`plugins/owner-grants.ts`). Target the app key; payload `app`, `bot`, and the
   * refs given or taken. Each ref also has its own `plugin_granted` / `plugin_revoked` row marked
   * `grantedAs: owner`.
   */
  "app_access.owner_granted",
  "app_access.owner_revoked",
  /**
   * An admin described what one Bot may do in one app, and the deployment's model chose the app's
   * actions for it (plugins/grant-translate.ts).
   *
   * Nothing changed: the set is a draft until the admin saves it, and the save is its own
   * `plugin.grants_changed` row. This one answers "who asked for these actions, in what words, and
   * what came back", including a set that never checked and a request no model was set up to answer.
   * Target the app; payload `actor`, `bot`, `app`, `text` (the admin's words), `outcome` (`written`,
   * `did_not_check`, `no_model` or `model_failed`), and when actions came back `grants`, `otherApps`,
   * `summary`, `explanation`, `warning`, `checked`, `attempts` and, for a set that did not check,
   * `error`.
   */
  "plugin.grants_translated",
  /**
   * A change to one Bot's actions on one app, saved together. Each action turned on or off also has
   * its own `plugin_granted` / `plugin_revoked` row; this one says they were one decision, by whom,
   * and, when the set was chosen from a description, the sentence. Target the app; payload `actor`,
   * `app`, `bot`, `added` and `removed` (refs), and `authoring` (`{ source: "english", text }`).
   */
  "plugin.grants_changed",
  // Every action a Bot takes on its computer, allowed or refused. Both, always: a trail that records
  // only what was permitted cannot answer whether the Bot tried.
  "computer.action_allowed",
  "computer.action_refused",
  // Permitted by policy, attempted, and did not succeed. Its own type because "allowed" reads as
  // "happened", and a trail that cannot tell those apart misleads exactly when it matters most.
  "computer.action_failed",
  // Permitted, attempted, and stopped mid-action by a person pressing Stop. Kept apart from
  // `action_failed` because a stop is not an outage: a count of failures that folds in every Stop
  // reports a broken computer where somebody simply changed their mind.
  "computer.action_stopped",
  // A person taking the wheel and giving it back. Recorded as a period rather than as keystrokes: the
  // useful fact for an investigator is that a human drove this browser between these two times, and
  // logging every click a person made would bury it while telling nobody anything.
  "computer.help_requested",
  "computer.help_cancelled",
  "computer.control_taken",
  "computer.control_released",
  // A credential a person entered by hand. The row records that it happened, what it was called and
  // which field it went in; the value is on a path this trail is not on.
  "computer.secret_requested",
  "computer.secret_supplied",
  // A Bot asking its owner to sign it in to a website, and how that ended. Never the username, the
  // password or a code: the row says which site, which request and whether a saved login was used.
  "computer.sign_in_requested",
  // The site accepted the password and asked for a verification code. Whether one was asked, never it.
  "computer.sign_in_code_requested",
  "computer.sign_in_completed",
  "computer.sign_in_failed",
  "computer.sign_in_cancelled",
  // A login saved to, or removed from, a person's Passwords. The site and username id, never the value.
  "password.saved",
  "password.deleted",
  // Escouade (#225) : l'accord d'une personne pour qu'un collègue IA se connecte à un site sans lui
  // redemander. Donné (ou reconfirmé), retiré, suspendu avec sa raison. Le site, l'identifiant par
  // son id, le collègue IA ; jamais le nom d'utilisateur ni le mot de passe.
  "password.grant_added",
  "password.grant_removed",
  "password.grant_suspended",
  // The computer itself being stopped or wiped. `reset` destroys every login the Bot had, which is
  // both the recovery path and the most consequential button on the admin page, so who pressed it and
  // when is exactly the sort of thing an investigator needs and nothing else records.
  "computer.stopped",
  "computer.reset",
  // A browser's data wiped by the person working it: a Bot's, by whoever held its wheel, or the person's own. Every
  // login in it goes, as with a reset, so who did it and to which browser is worth a row; the Bot's files stay.
  "computer.browser_cleared",
  // A computer moved onto the current image. Its files and sign-ins are kept, but a running one is
  // restarted, which interrupts whatever it was doing, so who asked is worth a row.
  // Escouade (#321) : plus rien ne l'écrit, la mise à jour d'un ordinateur est retirée avec le
  // Sandbox (#303). Le type reste pour les lignes déjà inscrites au registre, qui doivent encore se
  // lire et se filtrer.
  "computer.updated",
  /**
   * The boundary this deployment booted with.
   *
   * The live policy is held in memory, so a restart returns to the configured default unless the
   * saved row is loaded again. This boot event records the boundary that is actually in force, so an
   * audit reader can interpret earlier policy changes against the deployment state that followed.
   *
   * Written on every boot rather than only when something was lost, because the trail cannot know
   * what the previous process had, and "the deployment restarted with this boundary" is the fact that
   * matters either way.
   */
  "computer.policy_loaded",
  /**
   * An admin saved the boundary: added a rule, removed one, or switched trial mode.
   *
   * The policy table holds only the current rules and who saved them last, and the trail recorded the
   * boundary only at start-up, so "who added the rule that stopped this, and when" had no answer, and
   * nor did "what did the boundary say last Tuesday". Every save writes one, even one that changed
   * nothing, because the save itself is the event.
   *
   * Payload: `by` (the admin's address), `added` and `removed` (each `{ list, rule, name? }`, where
   * `list` is `deny` or `allow` and `name` is the rule's label), `mode` (`{ before, after }`), the
   * whole policy `before` and `after`, and `authoring` (`{ source: "english", text }`) when the rule
   * was written from a sentence in plain English, with the sentence.
   */
  "computer.policy_changed",
  /**
   * An admin described a boundary in English and the deployment's model wrote it as a rule.
   *
   * Nothing changed: the rule is a draft until the admin saves it, and the save is its own row. This
   * one answers "who asked for this rule, in what words, and what came back", including a rule that
   * never compiled and a request no model was set up to answer. Target `policy`; payload `actor`,
   * `text` (the admin's words), `outcome` (`written`, `did_not_compile`, `no_model` or
   * `model_failed`), and when a rule came back `rule`, `effect`, `summary`, `explanation`, `warning`,
   * `compiled`, `attempts` and, for one that did not compile, `error`.
   */
  "computer.policy_translated",
  /**
   * Whether this deployment gives each Bot a computer of its own, said out loud at boot.
   *
   * Without a supervisor every Bot shares one browser, which is a legitimate way to run on a laptop
   * and the opposite of what per-Bot isolation promises. The difference is invisible: the screens look
   * identical, the trail looks identical, and a Bot acting on another Bot's session looks exactly like
   * a Bot acting on its own. Nothing in the product distinguishes them, so nothing would.
   *
   * So the deployment states which one it is, once, where it cannot be argued with later. Same reason
   * as `computer.policy_loaded`: the trail records the boundary that is actually in force.
   */
  "computer.isolation_loaded",
  /**
   * The Bot declined something it was asked to do.
   *
   * Every event above records an action a Bot took, decided on by the gateway. A model that refuses
   * before calling any tool takes no action, so the gateway never sees it. This event is the audit
   * trail's record that the Bot was asked to do something and declined before acting.
   *
   * For governance, "this Bot was probed six times last week" is a question the trail answers, and a
   * refusal is the evidence of the attempt.
   *
   * Self-reported. The Bot calls this because it was told to, so a model
   * that declines and says nothing still writes nothing. It records more than zero, which is what
   * there was, and it is not a control, nothing here is enforced by it.
   */
  "bot.declined",

  /*
   * What a Bot may answer with, decided per Bot and recorded like anything else it is trusted with.
   *
   * A component is a capability you grant, so the trail has to answer the same questions a connector
   * or a skill does: who gave this Bot this, when, and who took it away again. Publishing is here for
   * the same reason, it changes what every Bot in the deployment is offered at once, which is the
   * largest single change anybody can make on this surface.
   *
   * `component.refused` records a Bot reaching for something it does not hold. Everything else is a decision somebody made
   * on purpose; this is a Bot reaching for something it does not hold. It is written by the same
   * decision point the app asks before every render, so a grant revoked mid-conversation leaves a row
   * rather than a component that quietly stops appearing.
   */
  "component.granted",
  "component.revoked",
  "component.published",
  "component.unpublished",
  "component.draft_saved",
  // A build's own description, replaced by a newer build's where nobody here had edited it.
  "component.description_updated",
  "component.refused",

  /*
   * A component reading real data, rather than being handed figures by a model.
   *
   * Recorded like any other tool call because that is what it is: something acting on this
   * deployment's data on a Bot's behalf. `reads` names the source in a few words, so a reader can see
   * what a component actually touched without opening it.
   *
   * `component.function_failed` is deliberately not a refusal. Nothing was forbidden, the read
   * broke, and filing a broken query as a policy event teaches a reader to distrust the policy
   * events that are real.
   */
  "component.function_granted",
  "component.function_revoked",
  "component.function_called",
  "component.function_refused",
  "component.function_failed",
  /*
   * Who may use this deployment, and at what level.
   *
   * On the trail rather than only in the table, because the table holds the current answer and this
   * is the only place that says who changed it and when. "Why does this person have admin" and "who
   * removed them" are questions a table of current state cannot answer at all.
   */
  "person.role_changed",
  "person.services_changed",
  "person.access_revoked",
  "person.access_restored",
  /*
   * Escouade (#549) : un administrateur commence à sortir le registre dans un fichier. Écrite avant
   * le premier octet, comme l'était `audit.exported` avant que l'export parte en flux : un export
   * dont aucune trace ne peut être écrite ne commence pas. Target `audit_trail` ; payload `format`
   * et `filters`.
   */
  "audit.export_started",
  /*
   * An administrator took the trail out as a file. The trail is evidence, so who copied how much of
   * it, under which filter, belongs on it too.
   *
   * Escouade (#549) : écrite à la fin du flux, avec ce qui permet de vérifier le fichier reçu :
   * `rows` (lignes du fichier, en-tête non comprise), `bytes`, `sha256` (l'empreinte du fichier
   * entier, en hexadécimal, comme l'écrit `sha256sum`) et `complete`. Un export interrompu (la
   * personne ferme la page, la base répond une erreur) s'écrit `complete: false`, sans empreinte,
   * avec les lignes envoyées jusque-là. Ses `rows` et `bytes` comptent ce que le serveur a mis en
   * file pour le client, pas ce que le client a reçu : le réseau en garde une part en route.
   */
  "audit.exported",
  /**
   * An admin asked the trail a question in plain English, and the deployment's model turned it into
   * filters (`audit-ask.ts`).
   *
   * Nothing changed and nothing left: the answer is the trail's own rows under those filters, drawn
   * on the admin's screen. Recorded because a question names what somebody went looking for, and the
   * filters say what they were shown. Target `audit_trail`; payload `actor`, `question`, `outcome`
   * (`answered`, `partly_answered`, `unanswerable`, `not_valid`, `no_model` or `model_failed`), and
   * when there was an answer `filters`, `reading`, `unanswered` and `attempts`; `problems` when the
   * model's filters could not be used.
   */
  "audit.asked",
  /**
   * An admin asked what would happen if a Bot took an action, in plain English, and the deployment's
   * model read it as one action (`what-if.ts`). Nothing changed. Target `governance`; payload
   * `actor`, `question`, `outcome` (`parsed`, `unclear`, `not_valid`, `no_model` or `model_failed`),
   * and `action` and `attempts` when it was read; `problems` when it couldn't be.
   */
  "what_if.asked",
  /**
   * An admin checked what OpenBot's controls decide about one action: one they confirmed from a
   * question (`from: "question"`), or an audit row's (`from: "audit_row"`, with `eventId`, for "Why
   * did this happen?"). Nothing changed. Target `governance`; payload `actor`, `action`, `outcome`
   * and `decidedBy`, the control that settled it.
   */
  "what_if.checked",
  /*
   * Getting in, and being turned away.
   *
   * The trail had nothing about sign-in at all, which left two questions unanswerable. Anybody who
   * could edit `INITIAL_ADMIN_EMAILS` granted themselves the administrator role on their next
   * sign-in and no row anywhere said it had happened, because the floor is re-applied silently by
   * design. And revoking somebody deletes their sessions, which were the only record that they had
   * ever been here: after a revocation the deployment could not show that the person had signed in,
   * let alone when or how often.
   *
   * `session.refused` is the one somebody investigating actually reaches for. A revoked person still
   * holding a bookmark, or an address outside the deployment trying the front door, produces nothing
   * else anywhere.
   */
  "session.signed_in",
  "session.refused",
  "person.admin_by_configuration",
  /*
   * A company's own identity provider, added or taken away.
   *
   * Whoever holds this decides who can sign in at all, so the two ends of its life belong on the
   * trail next to the roles it hands out.
   */
  "identity_provider.registered",
  /*
   * Escouade (#357) : une mise à jour par `/sso/update-provider` (son secret client, son domaine,
   * ses adresses), sans la valeur de ce qui change : les noms des champs seulement.
   */
  "identity_provider.updated",
  "identity_provider.removed",
  /*
   * What a Bot is and what it may reach.
   *
   * The trail recorded every mouse movement a Bot made and could not answer "who pointed this Bot at
   * that host, and when", which is the first question asked in an incident. A Bot's endpoint is
   * where conversation content is sent and its callback token is a capability handed to somebody
   * else's infrastructure, so the two ends of both belong here.
   *
   * `bot.updated` carries what changed rather than the new values: the endpoint is worth naming, and
   * a key never is.
   */
  "bot.created",
  "bot.updated",
  "bot.duplicated",
  "bot.hidden",
  "bot.unhidden",
  "bot.pinned",
  "bot.unpinned",
  "bot.deleted",
  "bot.callback_token_issued",
  "bot.callback_token_revoked",
  /*
   * A Bot was asked for a computer of its own and refused it: the person does not hold "Isolated
   * Bots", the Bot belongs to no person, or this deployment cannot make a second computer. The row is
   * the only trace of the attempt, since nothing about the Bot changed. `payload.reason` says which.
   */
  "bot.isolation_refused",
  /*
   * Un collègue IA à adresse externe refusé : création, duplication, changement d'adresse ou essai
   * de connexion par un non-administrateur (`reason: "not_admin"`), adresse externe posée sur le
   * collègue IA d'un non-administrateur (`"owner_not_admin"`), ou lancement d'un collègue IA externe
   * dont le propriétaire n'est pas administrateur (`attempted: "run"`). Voir
   * `agents/external-endpoint.ts`.
   */
  "bot.external_endpoint_refused",
  /*
   * A Bot's lifecycle as one person runs it: paused, resumed, reset, how loudly it may reach them,
   * a follow-up it scheduled for itself, and a delegated task somebody stopped. See agents/lifecycle.ts.
   */
  "bot.paused",
  "bot.resumed",
  "bot.reset",
  "bot.notifications_changed",
  "bot.follow_up_scheduled",
  "bot.follow_up_cancelled",
  "bot.handoff_stopped",
  /*
   * Escouade (#81) : un administrateur marquait un collègue IA chef d'équipe, ou retirait le
   * marqueur, sur la page du collègue. Plus écrits depuis la spec 16, qui a retiré le marqueur et sa
   * route (question 11) : les types restent pour que les lignes déjà écrites restent lisibles et
   * filtrables.
   */
  "bot.team_lead_marked",
  "bot.team_lead_unmarked",

  /*
   * One Bot handing work to another.
   *
   * BOTH OUTCOMES, and the refused one is the more important of the pair. A hop that happened is
   * visible in the transcript anyway; a hop that was refused is invisible everywhere else, and
   * "why did this Bot not ask the specialist" is a question somebody asks about an answer that came
   * back thin. The refusal row names which cap or which missing grant stopped it.
   *
   * `agent.handoff_offered` is written when the hop is accepted and made durable, not when the other
   * Bot answers. The two are minutes apart on a busy cluster, and a trail that only recorded
   * completion would be silent about work that was accepted and then lost.
   */
  "agent.handoff_offered",
  "agent.handoff_refused",
  /*
   * And what became of one, which is a different question from whether it was accepted.
   *
   * `delivered` is the other Bot's turn being on record. `failed` is a hop that will be tried again.
   * `retried` is the one worth its own name: a hop on its second attempt may already have run that
   * Bot, spent a model call and posted an answer before its owner died, so a person looking at two
   * similar answers can tell a duplicate from a mystery.
   */
  "agent.handoff_delivered",
  "agent.handoff_failed",
  "agent.handoff_retried",
  /*
   * Escouade (#152, spec 01 §5) : une consultation lancée par un collègue IA (`run_subagent` avec
   * `colleague`), écrite quand elle finit, dans la chaîne de la demande, sur la personne et avec
   * l'initiateur du tour qui consulte. Les lectures du spécialiste ont leurs propres lignes
   * (`mcp.call_succeeded`, initiateur `consultation`) ; celle-ci dit la consultation elle-même.
   * `agent.consulted` : le spécialiste a rendu sa réponse. `agent.consultation_failed` : il ne l'a pas
   * rendue, et `payload.reason` dit pourquoi (`timeout`, `quota`, `error`, `approval_needed` avec
   * `tool`, `stopped`). Cible `agent` (le spécialiste) ; `payload` : `bot` et `from` (le collègue qui
   * consulte), `to`, `run` (le tour qui consulte), `characters` (la longueur de la tâche et de la forme
   * de réponse), `durationMs`, `steps`. Ni la tâche, ni la réponse, ni un message d'erreur. Une
   * consultation refusée avant de partir n'écrit pas de ligne (spec 01, question ouverte 5).
   */
  "agent.consulted",
  "agent.consultation_failed",
  /*
   * A Bot asking a person instead.
   *
   * The counterpart to the rows above, and the one that says a chain stopped on purpose. Without it
   * a Bot that correctly refused to guess looks identical to one that ran out of things to try: both
   * end in a sentence to the person and neither leaves a trace of the decision.
   *
   * `agent.escalation_failed` is a question that reached nobody. It is the row worth finding later:
   * the Bot stopped, the person was never asked, and nothing else anywhere says so.
   */
  "agent.escalated",
  "agent.escalation_failed",
  /*
   * Escouade (#409) : une question que d'autres personnes que le propriétaire auraient lue (une
   * conversation de groupe, un canal partagé), retenue par le partage privé : refusée par le
   * propriétaire à sa carte (`reason: private_share_denied`, écrite avec sa décision), ou avant elle,
   * qu'elle n'aurait pas montrée en entier (`private_share_not_shown_whole`). Un refus, comme
   * `agent.handoff_refused` pour un relais : la ligne ne garde ni la question ni son pourquoi, qui
   * viennent de la conversation privée.
   */
  "agent.escalation_refused",
  /*
   * A worker's bearer secret did not check out at `/internal/routines/run`, and every routine this
   * deployment has stopped firing until somebody notices.
   *
   * Recorded because that route answers a refusal with the exact same 401 for a missing header, a
   * wrong secret, and a deployment that never configured one — deliberately, so a caller cannot tell
   * those apart from the wire. Which means the wire is also the only place this trail could otherwise
   * be read from, and it was told nothing. `payload.reason` carries the distinction the response
   * withholds; the offered credential never does.
   */
  "routines.dispatch_refused",
  /** A person pressed Run now on a routine: real work, outside its schedule. */
  "routines.run_requested",
  /** An authenticated trigger (webhook, provider, email, Slack) queued a responsibility run. */
  "responsibility.triggered",
  /*
   * The approval gate and the person, kept apart so a reader never mistakes one for the other.
   *
   * `approval.evaluated` is the gate's own verdict on an action (`payload.decidedBy: "policy"`): a
   * built-in safety requirement, a custom rule, the auto-review model, or the person's default.
   * `approval.person_decided` is a human pressing allow once, always, deny or done
   * (`payload.decidedBy: "person"`). `approval.withdrawn` is a pending request closed without a
   * decision, with its reason: approvals switched off, or a rule that now allows it.
   * Rule changes and settings changes, a person's own and the team's, are on the trail for the same
   * reason a grant is.
   */
  "approval.evaluated",
  "approval.person_decided",
  "approval.withdrawn",
  /*
   * Escouade (#375) : la reprise d'une décision close sans rien faire, parce que sa demande n'existe
   * plus (la personne a été supprimée entre la décision et la reprise). Écrite par le déploiement,
   * cible `approval` (l'identifiant de la demande), sur la personne de la décision ; `payload.reason`
   * vaut `request_not_found`, et ne cite rien de ce que la demande contenait.
   */
  "approval.resume_closed",
  /*
   * A rule change carries who made it (the row's actor) and, for a team rule, the team rules `before`
   * and `after`. Rules saved together from a description are one row, targeted `team`, with `added`
   * and `authoring` (`{ source: "english", text }`).
   */
  "approval.rule_changed",
  "approval.settings_changed",
  /**
   * An admin described team approval rules in English and the deployment's model wrote them as rule
   * rows (approvals/rule-translate.ts).
   *
   * Nothing changed: the rows are a draft until the admin saves them, and the save is its own
   * `approval.rule_changed` row. This one answers "who asked for these rules, in what words, and what
   * came back", including rows that never checked and a request no model was set up to answer.
   * Target `approval_rule`; payload `actor`, `text` (the admin's words), `outcome` (`written`,
   * `did_not_check`, `no_model` or `model_failed`), and when rows came back `rules`, `summary`,
   * `explanation`, `warning`, `checked`, `attempts` and, for rows that did not check, `error`.
   */
  "approval.rules_translated",
  /**
   * An admin saved guidance for auto-review, or removed it (approvals/reviewer-guidance.ts). The
   * reviewer reads it with every action it reviews, below the built-in safety requirements.
   * Target `approval_settings` `team`; payload `actor`, `change` (`saved` or `removed`), `before` and
   * `after` (the guidance either side, null for none), and on a save `reading`: `summary` and
   * `explanation`, the independent reading of the words the admin saw before saving.
   */
  "approval.guidance_changed",
  /*
   * Enterprise controls (server/src/admin). Every switch an administrator flips is on the trail with
   * who flipped it, because the table only holds the current answer.
   *
   * `capability.changed` is one switch: `scopeKind`, `scopeId`, `capability`, `allowed`, `by`.
   * Switches saved together from a description (admin/capability-translate.ts) are one row each, and
   * each also carries `before` (the switch's value, null when unset), `batch` (one id for the save)
   * and `authoring` (`{ source: "english", text }`).
   */
  "capability.changed",
  /**
   * An admin described a permission change in English and the deployment's model wrote it as switch
   * changes (admin/capability-translate.ts).
   *
   * Nothing changed: the changes are a draft until the admin saves them, and the save is its own
   * `capability.changed` rows. This one answers "who asked for this change, in what words, and what
   * came back", including changes that never checked and a request no model was set up to answer.
   * Target `capability`; payload `actor`, `text` (the admin's words), `outcome` (`written`,
   * `did_not_check`, `no_model` or `model_failed`), and when changes came back `changes`, `summary`,
   * `explanation`, `warning`, `checked`, `attempts` and, for changes that did not check, `error`.
   */
  "capability.changes_translated",
  "enterprise.setting_changed",
  // Turning SSO-required on ended the sessions made before it.
  "auth.sessions_revoked",
  /*
   * A save carries the scope, the mode, the rules and who saved it, and `authoring`
   * (`{ source: "english", text }`) when the list was written from a sentence in plain English.
   */
  "network_policy.changed",
  "network_policy.removed",
  /**
   * An admin described the network allowlist in English and the deployment's model wrote it as
   * entries (admin/network-translate.ts).
   *
   * Nothing changed: the list is a draft until the admin saves it, and the save is its own
   * `network_policy.changed` row. This one answers "who asked for this list, in what words, and what
   * came back", including a list that never parsed and a request no model was set up to answer.
   * Target `network_policy`; payload `actor`, `text` (the admin's words), `outcome` (`written`,
   * `did_not_parse`, `no_model` or `model_failed`), and when a list came back `mode`, `rules`,
   * `summary`, `reachable`, `explanation`, `warning`, `parsed`, `attempts` and, for one that did not
   * parse, `error`.
   */
  "network_policy.translated",
  /*
   * Somebody named in INITIAL_ADMIN_EMAILS signing in with a social provider while SSO is required.
   * Allowed, so a broken identity provider cannot lock the deployment out, and loud: it is the one
   * sign-in that bypasses the rule.
   */
  "session.break_glass",
  /* SCIM 2.0: a directory creating, suspending and restoring somebody. */
  "person.provisioned",
  "person.deprovisioned",
  "person.reprovisioned",
  /* An administrator ending a member's computers, and the sweep that ends unused ones. */
  "computer.terminated",
  "computer.terminated_inactive",
  /* A Bot connected to, or disconnected from, a Slack, Teams or SMS conversation. */
  "delivery.linked",
  "delivery.unlinked",
  /*
   * A person linking an outside account to themselves (a Slack link code, a GitHub sign-in). Target
   * the link id; payload `actor` and `provider` only, never the subject, realm or credential id.
   */
  "identity.linked",
  /*
   * A person removing their own link to an outside account (Slack, GitHub). The link and its stored
   * token go here; nothing is changed at the provider.
   */
  "identity.unlinked",
  /*
   * A removed person's linked account retired by the removal: marked `needs_reconnect`, its stored
   * token (if any) revoked here. Target the link id; payload `actor` (the remover, not always a user
   * id, so never `actorUserId`), `owner` (the removed person), `provider`, `reason`
   * ("person_removed") and `credentialRevoked` (whether this removal revoked a live token). Never the
   * subject, realm or credential id.
   */
  "identity.link_retired",
  /* Routines, however they were made: by a person on the screen or by a Bot through its tools. */
  "routine.created",
  "routine.updated",
  "routine.deleted",
  "routine.enabled_changed",
  /* A run refused because its model is not on the team model allowlist. */
  "model.refused",
  /*
   * A Recorder extension's bearer turned away: malformed, unknown or revoked, the person removed,
   * their organization sign-in ended, or no role. Target the first 16 hex digits of the token's
   * SHA-256, never the token; payload `reason` and `path`. At most one row per digest and reason a
   * minute per replica, because a browser retrying a dead token would otherwise flood the trail.
   */
  "recorder.bearer_refused",
  /*
   * A browser connected to OpenBot as the Recorder, by whom and through which extension copy. Never
   * the token or the code; the label is the person's own name for the browser.
   */
  "recorder.connected",
  /*
   * A connection refused before it was made; payload `reason`: `origin`, an origin that is not the Recorder's (payload
   * `origin`, the one offered); `code`, a connect code that is unknown, expired or already used (payload `extensionId`
   * and `installId`, never the code); or `too_many_codes`, the person already holding ten unused codes (payload `via`).
   * A row that cannot be written is logged and the refusal stands.
   */
  "recorder.connect_refused",
  /*
   * A connection ended; payload `via`, how it was made (as on `recorder.connected`), and `reason`: replaced (the same
   * copy connected again), disconnected, revoked, signed_out (the person's sign-in here ended: payload `ending` says how,
   * a sign-out, sessions ended another way, the person removed, their organization ending the session it holds a copy
   * of) or expired (its lifetime ran out: the deployment ended it, payload `owner`); for a Bot's browser's connection,
   * which lasts one recording, stopped (the person's Stop), ended (the recording ended without one) or not-started (the
   * start it was for did not happen); for the person's own OpenBot browser's, cleared (they cleared that browser, and its
   * token went with the profile). Written in the transaction that ends the connection, as `recorder.connected` is in
   * the one that makes it.
   */
  "recorder.revoked",
  /*
   * A security row: a person's sign-in here was ending (payload `ending`) and their Recorder connections could not be
   * ended, after `attempts` tries (payload `error`, the database's complaint, never the query). The sign-in did not end
   * either, and whoever was ending it was told: the person signing out, the administrator, the directory. Target the
   * person.
   */
  "recorder.sign_out_failed",
  /*
   * The capture pass (the runtime's trajectory/connect) turned a caller away: an id that is not a UUID, no
   * Recorder bearer or one that no longer resolves, no role, the organization unable to answer, or a trajectory
   * already bound to another person. Target the trajectory id; payload `reason`. At most one row per person,
   * trajectory and reason a minute per replica.
   */
  "recorder.trajectory_refused",
] as const;

export type AuditEventType = (typeof auditEventTypes)[number];

export type { AuditInitiator };

export const PERSON_INITIATOR: AuditInitiator = { kind: "person" };

/** The deployment acting as itself: at start-up, or refusing a caller it could not identify. */
export const DEPLOYMENT_INITIATOR: AuditInitiator = { kind: "deployment" };

/**
 * The initiator a hop from `fromBotId` runs under.
 *
 * `origin` IS ALWAYS THE ROOT — what started the first run in the chain — and never another hop, so
 * a check that needs to know who is steering reads one field however deep the chain is. A source
 * that is itself a hop with no origin passes none on: an origin made up here would be read as fact.
 */
export function handoffInitiator(
  fromBotId: string,
  source: AuditInitiator | undefined,
): AuditInitiator {
  const root = source ?? PERSON_INITIATOR;
  if (root.kind === "handoff") {
    return root.origin
      ? { kind: "handoff", id: fromBotId, origin: root.origin }
      : { kind: "handoff", id: fromBotId };
  }
  return { kind: "handoff", id: fromBotId, origin: root };
}

/*
 * The vocabulary, kept as the declaration of what a row's `initiator_kind` can be.
 *
 * It no longer screens the `initiatorKind` filter. Screening there dropped an unrecognised kind
 * from the requested set, and a requested set left empty widened back into no filter at all; see
 * `matchesRequested`. An unrecognised kind is now simply a kind no row carries.
 */
export const auditInitiatorKinds = [
  "person",
  "deployment",
  "routine",
  "responsibility",
  "memory",
  "handoff",
  // Escouade (#82) : le tour d'un spécialiste consulté par son chef d'équipe.
  "consultation",
] as const;

export type AuditInitiatorKind = (typeof auditInitiatorKinds)[number];

export type AuditEventInput = {
  eventType: AuditEventType;
  targetType: string;
  targetId?: string;
  actorUserId?: string;
  /** Omitted means a person did it. */
  initiator?: AuditInitiator;
  payload: Record<string, unknown>;
};

/** Escouade (#549) : la transaction d'un changement, où sa trace s'écrit avec lui. */
export type AuditTransaction = Parameters<
  Parameters<Database["transaction"]>[0]
>[0];

export type AuditStore = {
  insert: (event: AuditEventInput) => Promise<void>;
  /**
   * Escouade (#549) : le même registre, sur la transaction d'un changement. Une ligne écrite ici
   * n'existe que si le changement est validé, et un refus du registre défait le changement
   * (`server/src/trace-obligatoire.ts`). Toujours là sur le registre de la base
   * ({@link createAuditStore}) ; absent d'un registre de test.
   */
  dans?: (transaction: AuditTransaction) => AuditStore;
  /**
   * Escouade (#909, huitième et neuvième lots) : une transaction sur la base du registre, pour un
   * changement qui n'écrit rien d'autre que sa ligne, parce que son état vit hors de la base (prendre
   * la main sur l'ordinateur d'un collègue IA, la lui rendre, lui donner un secret : sur son
   * ordinateur). La ligne s'y écrit d'abord, l'appel se fait, et elle n'est validée que s'il a
   * réussi. Toujours là sur le registre de la base ; absent d'un registre de test.
   */
  enTransaction?: <T>(
    travail: (transaction: AuditTransaction) => Promise<T>,
  ) => Promise<T>;
};

export type AuditEvent = {
  id: string;
  actorUserId: string | null;
  /** Read back as written, not narrowed to the union. */
  initiatorKind: string;
  initiatorId: string | null;
  eventType: string;
  targetType: string;
  targetId: string | null;
  payload: Record<string, unknown>;
  createdAt: string;
};

export type AuditEventQuery = {
  cursor?: string;
  limit: number;
  /**
   * One event type, or several separated by commas.
   *
   * Several, because the questions people arrive with cut across the events that answer them: "was
   * anything blocked" is a computer action refused, a component refused AND an MCP call rejected,
   * and a filter that returns only the first quietly hides two thirds of the refusals.
   */
  eventType?: string;
  /**
   * Types to leave out, separated by commas: what the personal edition's Activity does not show
   * (`app/src/lib/audit/outcome.ts`), asked of the server so a page of 50 is 50 rows a person reads.
   */
  excludeEventType?: string;
  /**
   * Tools whose successful calls to leave out, separated by commas: a call whose change is recorded
   * on its own row (`CALLS_RECORDED_AS_CHANGES` in `@openbot/shared/activity-rows`). A call that
   * failed is kept.
   */
  excludeCalls?: string;
  actorUserId?: string;
  /** One kind, or several separated by commas, the way `eventType` takes several. */
  initiatorKind?: string;
  /** One target type, or several separated by commas, the way `eventType` takes several. */
  targetType?: string;
  targetId?: string;
  /**
   * One Bot's rows, or several Bots' separated by commas: what each did (`payload.bot`) and what was
   * done to it (an `agent` target), the same two the audit page's Bot column reads. Asked of the server, so a Bot's actions older than
   * the newest page are found too. A folder given to a Bot before its row said `bot` named it as
   * `botId`, and is that Bot's row too.
   */
  bot?: string;
  /**
   * App calls (`mcp.call_*`) to these apps, separated by commas, matched by `appKey` so
   * `composio-gmail`, `arcade-Gmail` and `gmail` are one app. See `audit-filters.ts`.
   */
  app?: string;
  /** App calls of these tools, separated by commas, by the name the row records, in any case. */
  tool?: string;
  /** App calls that only read (`read`) or change something (`write`). */
  effect?: string;
  /**
   * What an action did, separated by commas, in the boundary's own words (`run_command`,
   * `navigate`, `write_tool`), derived from the row's tool and key as the gateway derives it.
   */
  intent?: string;
  /** Refusals by this boundary rule, its text exactly as recorded. One: a rule can hold commas. */
  rule?: string;
  /**
   * Escouade (#83) : les entrées d'une chaîne, tout ce qu'une demande de l'agent a déclenché
   * (`payload.chaine`). Voir `chaineCondition` dans `audit-filters.ts`.
   */
  chaine?: string;
  from?: string;
  to?: string;
};

export type AuditReader = {
  list: (query: AuditEventQuery) => Promise<{
    events: AuditEvent[];
    nextCursor?: string;
  }>;
};

type AuditCursor = {
  createdAt: string;
  id: string;
};

function normalizedKey(key: string) {
  return key.replaceAll(/[^a-zA-Z0-9]/g, "").toLowerCase();
}

function isSensitiveKey(key: string) {
  return (
    sensitiveKeys.has(key.toLowerCase()) ||
    sensitiveKeys.has(normalizedKey(key))
  );
}

export function redactAuditPayload(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(redactAuditPayload);
  }

  if (!value || typeof value !== "object") {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value).map(([key, nestedValue]) => [
      key,
      isSensitiveKey(key) ? "[REDACTED]" : redactAuditPayload(nestedValue),
    ]),
  );
}

export async function recordAuditEvent(
  store: AuditStore,
  event: AuditEventInput,
) {
  await store.insert({
    ...event,
    payload: redactAuditPayload(dansLaChaine(event.payload)) as Record<
      string,
      unknown
    >,
  });
}

/**
 * Escouade (#83) : le `payload` d'une entrée, avec la chaîne de la demande en cours quand il n'en
 * nomme pas une lui-même. C'est ce qui relie dans le registre tout ce qu'une demande a déclenché ;
 * voir `agents/chaine.ts`.
 */
export function dansLaChaine(
  payload: Record<string, unknown>,
): Record<string, unknown> {
  if (estUneChaine(payload.chaine)) return payload;
  const chaine = chaineCourante();
  return chaine ? { ...payload, chaine } : payload;
}

/**
 * Where code that should not hold the store writes to the trail.
 *
 * A sink rather than the store, so that code never touches the database. Written through
 * `recordAuditEvent`, which redacts the payload the same way every other write does.
 */
export type AuditSink = {
  record: (event: AuditEventInput) => Promise<void>;
};

export function auditSink(store: AuditStore): AuditSink {
  return { record: (event) => recordAuditEvent(store, event) };
}

function initiatorColumns(initiator: AuditInitiator | undefined) {
  if (!initiator)
    return { initiatorKind: "person" as const, initiatorId: null };
  if (initiator.kind === "person" || initiator.kind === "deployment") {
    return { initiatorKind: initiator.kind, initiatorId: null };
  }
  return { initiatorKind: initiator.kind, initiatorId: initiator.id };
}

/** One row as written, handed to anything that streams the trail elsewhere. */
export type AuditTapEvent = {
  /** Persisted row identity, stable across analytics delivery attempts. */
  id?: string;
  createdAt?: Date;
  /** Trusted native/headless action scope; never read from an analytics client. */
  runId?: string;
  threadId?: string;
  eventType: string;
  targetType: string;
  targetId?: string;
  actorUserId?: string;
  initiatorKind: string;
  initiatorId: string | null;
  payload: Record<string, unknown>;
};

export type AuditTap = (event: AuditTapEvent) => void;

const auditTaps = new Set<AuditTap>();

/**
 * Hear every row after it is written: the OpenTelemetry/SIEM exporter and Action Recording.
 *
 * After the insert, and only when it succeeded, so nothing is streamed that the trail does not hold.
 * A tap that throws is logged and ignored: streaming a row must never fail writing it.
 *
 * Escouade (#909, septième lot) : une ligne écrite dans la transaction d'un changement n'est
 * entendue qu'une fois cette transaction validée (`db/apres-validation.ts`), et jamais si elle est
 * défaite. Avant, elle l'était à son écriture : une transaction défaite ensuite laissait dehors une
 * ligne que le registre n'a pas gardée.
 */
export function addAuditTap(tap: AuditTap): () => void {
  auditTaps.add(tap);
  return () => auditTaps.delete(tap);
}

/** Notifie les sorties du registre avec l'identité de la ligne effectivement inscrite. */
export function notifyAuditTaps(row: AuditTapEvent) {
  diffuser(avecLaDemande(row));
}

/** La ligne, avec la demande en cours à son écriture (le passage et le fil d'un collègue IA). */
function avecLaDemande(row: AuditTapEvent): AuditTapEvent {
  const run = currentApprovalContext();
  return {
    ...row,
    ...(run ? { runId: run.runId, threadId: run.threadId } : {}),
  };
}

function diffuser(row: AuditTapEvent) {
  for (const tap of auditTaps) {
    try {
      tap(row);
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "audit-tap-failed",
          eventType: row.eventType,
          error: reasonWithoutStatement(error),
        }),
      );
    }
  }
}

export function createAuditStore(database: Database): AuditStore {
  return {
    insert: async ({ initiator, ...event }) => {
      const row = {
        ...event,
        ...initiatorColumns(initiator),
        payload: redactAuditPayload(dansLaChaine(event.payload)) as Record<
          string,
          unknown
        >,
      };
      const [persisted] = await database
        .insert(auditEvents)
        .values(row)
        .returning({ id: auditEvents.id, createdAt: auditEvents.createdAt });
      // Escouade (#909) : la demande lue à l'écriture ; les sorties, après la validation.
      const entendue = avecLaDemande({ ...row, ...persisted });
      if (!apresValidation(database, () => diffuser(entendue)))
        diffuser(entendue);
    },
    dans: (transaction) => createAuditStore(transaction as unknown as Database),
    enTransaction: (travail) => database.transaction(travail),
  };
}

function encodeCursor(cursor: AuditCursor) {
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

export class AuditQueryError extends Error {
  /** Ce que la route répond : la phrase seule, ou avec le code dont l'interface lit les mots. */
  readonly reponse: { error: string } | PersonError;

  constructor(reponse: string | PersonError) {
    super(typeof reponse === "string" ? reponse : reponse.error);
    this.name = "AuditQueryError";
    this.reponse = typeof reponse === "string" ? { error: reponse } : reponse;
  }
}

/**
 * Escouade (#951) : l'octet nul, que PostgreSQL refuse dans un texte comme dans un `jsonb`. Lié à la
 * requête, il répondait 500 à la liste et coupait l'export juste après l'en-tête : un fichier qui
 * passe pour un export vide.
 */
export const OCTET_NUL = "\0";

/**
 * The shape `audit_events.id` is, because that is what a cursor's id is compared against.
 *
 * Not a taste in ids: `lt(auditEvents.id, cursor.id)` is the DATABASE parsing this string, and
 * anything it cannot parse is `invalid input syntax for type uuid` raised from inside the reader.
 * Any version and any variant, because what the column accepts is what this must.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A caller's page marker, read as the two values the query builder will actually bind.
 *
 * WHAT ARRIVES HERE IS A STRING SOMEBODY TYPED. The cast below used to say `AuditCursor` outright,
 * which was a promise nobody could keep: this is `JSON.parse` over base64 out of a query parameter,
 * so the fields hold whatever the caller put in them — a stale bookmark from another deployment's
 * trail, a hand-edited link, a cursor from a screen that has since changed shape. It says
 * `Partial<AuditCursor>` now so that the checks below are the only thing narrowing it, and it
 * admits `null` and `undefined` because `JSON.parse` answers both.
 *
 * THE ID IS CHECKED AS A UUID AND NOT MERELY AS PRESENT, which is the whole of this function's
 * history. It asked `!parsed.id`, so every truthy value passed: `"event-1"`, a number, an object.
 * All three reach `lt(auditEvents.id, cursor.id)` in {@link createAuditReader}, where PostgreSQL
 * answers `invalid input syntax for type uuid` — or, for the number, `operator does not exist: uuid
 * < integer`. That is a `DrizzleQueryError` rather than an {@link AuditQueryError}, so it goes
 * straight past the admin route's catch and leaves as a 500 with the statement and every bound
 * value in its message. The route's 400 exists for exactly this: a cursor the server cannot read is
 * the caller's to fix, the way a bad `from` or `to` already is. The only id a cursor can honestly
 * carry is one {@link encodeCursor} wrote off a row, and that is always a uuid.
 *
 * AND THE TIMESTAMP IS CHECKED AS A STRING BEFORE IT IS CHECKED AS A DATE, because `Date.parse`
 * stringifies whatever it is handed and the reader does not. A `createdAt` of `2020` parses as the
 * YEAR 2020 and passes; `new Date(2020)` in the query builder is 2020 MILLISECONDS after 1970. The
 * two readings of one field differ by fifty years, the endpoint answers 200, and the page comes
 * from the wrong end of the trail with nothing saying so. A silent wrong page on the record of
 * whose credential was spent on what is worse than a refusal, so the shape is settled here.
 *
 * WHAT IS RETURNED IS THE TWO FIELDS, rebuilt, so nothing else the caller packed into the cursor
 * travels on into the query.
 */
function decodeCursor(cursor: string): AuditCursor {
  try {
    const parsed = JSON.parse(
      Buffer.from(cursor, "base64url").toString("utf8"),
    ) as Partial<AuditCursor> | null | undefined;

    if (
      typeof parsed?.id !== "string" ||
      !UUID.test(parsed.id) ||
      typeof parsed.createdAt !== "string" ||
      // Escouade (#951) : `Date.parse` lit une date suivie d'un octet nul, PostgreSQL non.
      parsed.createdAt.includes(OCTET_NUL) ||
      Number.isNaN(Date.parse(parsed.createdAt))
    ) {
      throw new AuditQueryError("cursor must be a valid audit page cursor");
    }
    return { id: parsed.id, createdAt: parsed.createdAt };
  } catch (error) {
    if (error instanceof AuditQueryError) throw error;
    throw new AuditQueryError("cursor must be a valid audit page cursor");
  }
}

/**
 * A comma-separated filter, read as the set of values it names.
 *
 * `undefined` means the caller did not ask, and the column goes unconstrained. `[]` means the caller
 * did ask, and named nothing this trail could hold — a different answer, and the one the conditions
 * below have to keep telling apart.
 *
 * A blank value counts as not asking, the way a blank `?limit=` still reads as the default page.
 * Anything else the caller typed is an ask.
 */
function requestedValues(raw: string | undefined) {
  if (raw === undefined || raw.trim() === "") return undefined;
  return raw
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

/**
 * The condition a requested set puts on a column, including the condition that nothing satisfies.
 *
 * An asked-for set that came out empty must narrow to nothing. It used to widen instead: both
 * comma-separated filters collapsed an empty set into `undefined`, which `and(...)` drops, so
 * `?initiatorKind=nonsense` — where the unrecognised kind was screened out of the set — answered
 * the question "what did this initiator do" with every row in the trail, indistinguishable from a
 * real result. On the record of whose credential was spent on what, handing back everything is the
 * wrong direction to fail.
 *
 * A value that matches nothing answers empty rather than 400, matching how every other value
 * parameter on this endpoint already behaves: `eventType`, `actorUserId`, `targetType` and
 * `targetId` all take a free-form string and answer with whatever it matches, and `eventType` names
 * a closed vocabulary just as `initiatorKind` does. What earns a 400 here is a value that cannot be
 * read at all — `from`, `to`, `cursor` — not one that reads fine and names no row. Rejecting an
 * unknown kind outright would also break `?initiatorKind=routine,nonsense`, which a caller unioning
 * kinds can still expect to answer for the kind it did name.
 */
function matchesRequested(column: PgColumn, values: string[] | undefined) {
  if (!values) return undefined;
  const [first, ...rest] = values;
  if (first === undefined) return sql`false`;
  if (rest.length === 0) return eq(column, first);
  return inArray(column, [first, ...rest]);
}

/** Leaves out the successful calls of these tools. Naming nothing leaves out nothing. */
function notSucceededCall(tools: string[] | undefined) {
  return tools && tools.length > 0
    ? or(
        ne(auditEvents.eventType, "mcp.call_succeeded"),
        isNull(auditEvents.targetId),
        notInArray(auditEvents.targetId, tools),
      )
    : undefined;
}

/**
 * The rows of any of these Bots: what each did (`payload.bot`) and what was done to it. A folder
 * given to a Bot before its row said `bot` named it as `botId`, and a routine is its Bot's,
 * whoever made it.
 */
function botCondition(bots: string[] | undefined) {
  if (!bots) return undefined;
  if (bots.length === 0) return sql`false`;
  const named = (column: SQL<string>) =>
    bots.length === 1 ? eq(column, bots[0] as string) : inArray(column, bots);
  return or(
    named(sql<string>`${auditEvents.payload} ->> 'bot'`),
    and(
      eq(auditEvents.targetType, "agent"),
      named(sql<string>`${auditEvents.targetId}`),
    ),
    and(
      eq(auditEvents.targetType, "host_access"),
      named(sql<string>`${auditEvents.payload} ->> 'botId'`),
    ),
    and(
      eq(auditEvents.targetType, "routine"),
      named(sql<string>`${auditEvents.payload} ->> 'agentId'`),
    ),
  );
}

export function createAuditReader(
  database: Database,
  /**
   * Escouade (#631) : une instance à services (`OPENBOT_SERVICES` en déclare au moins un). Le texte
   * d'un relais n'y est rendu par aucune ligne, quelle que soit sa date (`audit-partage-prive.ts`),
   * ni celui d'une question (#771). Absent : l'instance n'a pas de services.
   */
  options: { servicesEnabled?: boolean } = {},
): AuditReader {
  return {
    list: async (query) => {
      const conditions = [
        // Escouade (#354) : un type, ou une variante (`<type>:<variante>`) que son payload distingue.
        eventTypeCondition(requestedValues(query.eventType)),
        notEventTypeCondition(requestedValues(query.excludeEventType)),
        notSucceededCall(requestedValues(query.excludeCalls)),
        actorCondition(query.actorUserId),
        matchesRequested(
          auditEvents.initiatorKind,
          requestedValues(query.initiatorKind),
        ),
        matchesRequested(
          auditEvents.targetType,
          requestedValues(query.targetType),
        ),
        query.targetId ? eq(auditEvents.targetId, query.targetId) : undefined,
        botCondition(requestedValues(query.bot)),
        appCondition(requestedValues(query.app)),
        toolCondition(requestedValues(query.tool)),
        effectCondition(query.effect?.trim()),
        intentCondition(requestedValues(query.intent)),
        ruleCondition(query.rule),
        chaineCondition(query.chaine),
        query.from
          ? gt(auditEvents.createdAt, new Date(query.from))
          : undefined,
        query.to ? lt(auditEvents.createdAt, new Date(query.to)) : undefined,
      ];
      const cursor = query.cursor ? decodeCursor(query.cursor) : undefined;

      if (cursor) {
        // Bound as text and cast by PostgreSQL, not as a `Date`, which would drop the microseconds
        // the cursor below carries.
        const createdAt = sql`${cursor.createdAt}::timestamptz`;
        conditions.push(
          or(
            lt(auditEvents.createdAt, createdAt),
            and(
              eq(auditEvents.createdAt, createdAt),
              lt(auditEvents.id, cursor.id),
            ),
          ),
        );
      }

      const rows = await database
        .select({
          ...getTableColumns(auditEvents),
          /*
           * The row's own timestamp to the microsecond, for the cursor only.
           *
           * `created_at` keeps microseconds and a `Date` keeps milliseconds, so a cursor made from
           * `createdAt` named a moment just before the row it came from. The rows the next page
           * should have started with, written earlier in that same millisecond or at the same
           * instant, then compared as newer than the cursor and were on no page at all.
           */
          cursorCreatedAt: sql<string>`to_char(${auditEvents.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
        })
        .from(auditEvents)
        .where(and(...conditions))
        .orderBy(desc(auditEvents.createdAt), desc(auditEvents.id))
        .limit(query.limit + 1);
      const hasNextPage = rows.length > query.limit;
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);

      return {
        // Escouade (#587) : le texte d'un partage privé que la règle de #560 ne garde pas, retiré.
        // Escouade (#631) : sur une instance à services, celui de tout relais ; (#771) et de toute
        // question.
        // Escouade (#818) : ce que la carte d'une action masque, masqué aussi dans les lignes écrites
        // avant #794 et #803, et dans la portée et les messages d'erreur (audit-secrets-masques.ts).
        events: await withoutPrivateShareText(
          database,
          page.map(({ cursorCreatedAt: _cursorOnly, ...event }) =>
            sansSecretEnClair({
              ...event,
              createdAt: event.createdAt.toISOString(),
              payload: event.payload as Record<string, unknown>,
            }),
          ),
          { servicesEnabled: options.servicesEnabled === true },
        ),
        nextCursor:
          hasNextPage && last
            ? encodeCursor({
                id: last.id,
                createdAt: last.cursorCreatedAt,
              })
            : undefined,
      };
    },
  };
}

export function auditQueryFromUrl(url: URL): AuditEventQuery {
  /*
   * Parsed strictly, like every other paged list. This used to trim and require `/^\d+$/`
   * but fall back to 50 on anything else, so `?limit=abc`, `?limit=12abc`, `?limit=3.9`
   * and `?limit=` all silently returned the default page while `?from=garbage` on the same
   * endpoint answered 400. A typo in the page size is a caller error and names the parameter.
   */
  const parsedLimit = parsePageLimit(url.searchParams.get("limit"), 100);
  if (!parsedLimit.ok) {
    throw new AuditQueryError(parsedLimit.error);
  }
  const limit = parsedLimit.limit ?? 50;
  // Escouade (#951) : chaque paramètre passe ici, dates comprises (`Date.parse` admet l'octet nul, et
  // l'export écrit ses filtres au registre).
  const optional = (name: string) => {
    const value = url.searchParams.get(name) ?? undefined;
    if (value?.includes(OCTET_NUL))
      throw new AuditQueryError(
        personError("audit.filter_null_character", { parameter: name }),
      );
    return value;
  };

  const from = optional("from");
  if (from !== undefined && Number.isNaN(Date.parse(from))) {
    throw new AuditQueryError('Query parameter "from" must be a valid date.');
  }
  const to = optional("to");
  if (to !== undefined && Number.isNaN(Date.parse(to))) {
    throw new AuditQueryError('Query parameter "to" must be a valid date.');
  }

  /*
   * Fail fast on a stale or hand-edited bookmark. Without this the raw string travels into
   * `createAuditReader.list`, where `decodeCursor` threw a generic `Error` that escaped the
   * route's `AuditQueryError` catch as a 500. A corrupt cursor is a caller error, not a server
   * failure, and answers 400 like a bad `from`/`to` already does.
   */
  const cursor = optional("cursor");
  if (cursor !== undefined) {
    decodeCursor(cursor);
  }

  return {
    cursor,
    limit,
    eventType: optional("eventType"),
    excludeEventType: optional("excludeEventType"),
    excludeCalls: optional("excludeCalls"),
    actorUserId: optional("actorUserId"),
    initiatorKind: optional("initiatorKind"),
    targetType: optional("targetType"),
    targetId: optional("targetId"),
    bot: optional("bot"),
    app: optional("app"),
    tool: optional("tool"),
    effect: optional("effect"),
    intent: optional("intent"),
    rule: optional("rule"),
    chaine: optional("chaine"),
    from,
    to,
  };
}

/**
 * CSV export for the admin audit trail.
 *
 * The table at Admin > Audit is the only read surface, so a review that needs evidence —
 * a compliance pull, an incident timeline, a count of what policy refused — has nowhere to
 * take it. `GET /api/admin/audit-events?format=csv` answers the same filtered query as the
 * JSON list and returns it as RFC 4180 CSV. Payloads arrive here already redacted (see
 * `redactAuditPayload`), and the export carries them as one JSON column rather than spreading
 * unknown keys across columns a spreadsheet would then misread.
 *
 * Escouade (#549) : sans plafond. L'export s'arrêtait à 5 000 lignes, et un mois d'activité ne
 * sortait pas d'un seul tenant. Il part désormais en flux, page après page, tiré par le client
 * (`auditExportStream`) : le serveur ne tient jamais plus d'une page ou deux en mémoire, quelle que
 * soit la période.
 */
export const AUDIT_EXPORT_PAGE_SIZE = 500;

export const AUDIT_EXPORT_COLUMNS = [
  "id",
  "createdAt",
  "eventType",
  "actorUserId",
  "initiatorKind",
  "initiatorId",
  "targetType",
  "targetId",
  "decisionAllowed",
  "decisionRule",
  "bot",
  "payload",
] as const;

/**
 * One CSV cell.
 *
 * A spreadsheet runs a cell that starts with `=`, `+`, `-` or `@` (or a tab or carriage return
 * ahead of one) as a formula, and audit rows carry text people and Bots control: names, URLs,
 * target IDs. Such a cell is prefixed with `'` so it opens as the text it is (OWASP's CSV injection
 * guidance). JSON payloads start with `{` and timestamps and IDs with a digit or letter, so nothing
 * the trail itself writes is changed.
 */
function toCsvCell(value: string): string {
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  if (
    text.includes('"') ||
    text.includes(",") ||
    text.includes("\n") ||
    text.includes("\r")
  ) {
    return `"${text.replaceAll('"', '""')}"`;
  }
  return text;
}

function auditEventToCsvRow(event: AuditEvent): string {
  const payload = event.payload ?? {};
  const decision = (payload.decision ?? {}) as {
    allowed?: unknown;
    rule?: unknown;
  };
  const cells = [
    event.id,
    event.createdAt,
    event.eventType,
    event.actorUserId ?? "",
    event.initiatorKind ?? "",
    event.initiatorId ?? "",
    event.targetType ?? "",
    event.targetId ?? "",
    typeof decision.allowed === "boolean" ? String(decision.allowed) : "",
    typeof decision.rule === "string" ? decision.rule : "",
    typeof payload.bot === "string" ? payload.bot : "",
    JSON.stringify(payload),
  ];
  return cells.map(toCsvCell).join(",");
}

export function auditEventsToCsv(events: AuditEvent[]): string {
  const header = AUDIT_EXPORT_COLUMNS.join(",");
  if (events.length === 0) return `${header}\n`;
  return `${header}\n${events.map(auditEventToCsvRow).join("\n")}\n`;
}

/**
 * Escouade (#549) : ce qu'un export a envoyé, pour la ligne `audit.exported` qui le clôt.
 *
 * `sha256` est l'empreinte des octets envoyés, en hexadécimal minuscule, celle que `sha256sum`
 * calcule sur le fichier reçu ; elle n'est donnée que pour un export allé au bout. `rows` compte les
 * lignes d'événements, sans l'en-tête.
 */
export type AuditExportSummary =
  | { complete: true; rows: number; bytes: number; sha256: string }
  | { complete: false; rows: number; bytes: number };

/**
 * Escouade (#549) : l'export CSV d'une période entière, en flux, sans plafond.
 *
 * Les lignes viennent page par page du même lecteur que la liste JSON, si bien que le fichier et le
 * tableau ne disent jamais autre chose pour un même filtre. `cursor` et `limit` sont la pagination
 * de la liste, pas celle de l'export, et sont ignorés : l'export prend tout ce que les filtres
 * trouvent.
 *
 * TIRÉ PAR LE CLIENT. Une page n'est lue que quand le client a pris la précédente (`pull`), et rien
 * n'est gardé une fois envoyé : le serveur tient au plus une page ou deux, quelle que soit la
 * période. L'empreinte se calcule au fil des octets envoyés.
 *
 * `onEnd` reçoit ce qui a été envoyé, une fois et une seule : à la fin du fichier, avant que le flux
 * se ferme, ou à l'interruption (le client part, la base répond une erreur). Si `onEnd` échoue à la
 * fin, le flux finit en erreur : le client reçoit un fichier en échec, pas un fichier qui aurait
 * l'air complet sans que le registre le porte.
 */
export function auditExportStream(
  reader: AuditReader,
  baseQuery: AuditEventQuery,
  options: {
    onEnd: (summary: AuditExportSummary) => Promise<void>;
    pageSize?: number;
  },
): ReadableStream<Uint8Array> {
  const pageSize = options.pageSize ?? AUDIT_EXPORT_PAGE_SIZE;
  const { cursor: _paging, limit: _limit, ...filters } = baseQuery;
  const encoder = new TextEncoder();
  const empreinte = createHash("sha256");
  let rows = 0;
  let bytes = 0;
  let cursor: string | undefined;
  let headerSent = false;
  let ended = false;

  const send = (
    controller: ReadableStreamDefaultController<Uint8Array>,
    text: string,
  ) => {
    const chunk = encoder.encode(text);
    empreinte.update(chunk);
    bytes += chunk.byteLength;
    controller.enqueue(chunk);
  };

  /** L'interruption, dite une fois ; son échec ne cache pas celui qui l'a causée. */
  const interrupted = async () => {
    if (ended) return;
    ended = true;
    await options
      .onEnd({ complete: false, rows, bytes })
      .catch((error: unknown) => {
        console.error(
          JSON.stringify({
            type: "audit-export-interruption-non-inscrite",
            note: "Un export du registre s'est interrompu, et sa fin n'a pas pu être inscrite au registre. Sa ligne audit.export_started y est.",
            rows,
            bytes,
            error: reasonWithoutStatement(error),
          }),
        );
      });
  };

  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        if (ended) return;
        if (!headerSent) {
          headerSent = true;
          send(controller, `${AUDIT_EXPORT_COLUMNS.join(",")}\n`);
          return;
        }
        let page: Awaited<ReturnType<AuditReader["list"]>>;
        try {
          page = await reader.list({ ...filters, limit: pageSize, cursor });
        } catch (error) {
          await interrupted();
          controller.error(error);
          return;
        }
        if (page.events.length > 0) {
          send(
            controller,
            `${page.events.map(auditEventToCsvRow).join("\n")}\n`,
          );
          rows += page.events.length;
        }
        if (page.nextCursor) {
          cursor = page.nextCursor;
          return;
        }
        ended = true;
        const summary: AuditExportSummary = {
          complete: true,
          rows,
          bytes,
          sha256: empreinte.digest("hex"),
        };
        try {
          await options.onEnd(summary);
        } catch (error) {
          console.error(
            JSON.stringify({
              type: "audit-export-non-inscrit",
              note: "Un export du registre est allé au bout, mais sa fin n'a pas pu être inscrite au registre : le fichier est rendu en échec. Sa ligne audit.export_started y est.",
              ...summary,
              error: reasonWithoutStatement(error),
            }),
          );
          controller.error(error);
          return;
        }
        controller.close();
      },
      async cancel() {
        await interrupted();
      },
    },
    // Une page d'avance au plus : la suivante n'est lue que quand le client a pris celle-ci.
    { highWaterMark: 1 },
  );
}
