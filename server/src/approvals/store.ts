import { GRIST_ADD, GRIST_UPDATE } from "@openbot/shared/grist-update";
import { personError } from "@openbot/shared/person-messages";
import { DEFAULT_ACTION_KIND_POLICY } from "@openbot/shared/standing-rule";
import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  notExists,
  sql,
} from "drizzle-orm";
import { estUneChaine } from "../agents/chaine";
import {
  type AuditEventInput,
  type AuditStore,
  createAuditStore,
  recordAuditEvent,
} from "../audit";
import { pourPostgres } from "../db/caracteres-refuses";
import type { Database } from "../db/client";
import {
  approvalConversationGrants,
  approvalPreferences,
  approvalRequests,
  approvalRules,
  approvalTeamRules,
  approvalTeamSettings,
} from "../db/schema/approvals";
import { channels, channelThreads } from "../db/schema/core";
import { routineRuns } from "../db/schema/coworker";
import { groupMessages } from "../db/schema/group";
import { responsibilityRuns } from "../db/schema/responsibilities";
import { workItems } from "../db/schema/work";
import { currentEdition } from "../edition";
import { inCheckInTask } from "../tasks/check-in-thread";
import { auMieux, inscription } from "../trace-obligatoire";
import { verifiedAddScope } from "./grist-add";
import {
  type GristOrganizationsOf,
  gristModeChanged,
  unverifiedGristHistory,
} from "./grist-update";
import {
  ACTION_KINDS,
  type ActionKindPolicy,
  type ApprovalAction,
  ApprovalNotFoundError,
  type ApprovalPolicyStore,
  type ApprovalPreferences,
  type ApprovalRecord,
  ApprovalRefusedError,
  type ApprovalRuleAuthoring,
  type ApprovalRuleInput,
  type ApprovalStore,
  type ApprovalTeamSettings,
  type ApprovalTransaction,
  type HostCommandPolicy,
  type LigneManquee,
  maskSecretsInText,
  offersStandingRule,
  type RuleBehaviour,
  SERVED_LIKE_LIMIT,
  targetSubject,
} from "./types";
import { createTourPartage } from "./un-seul-tour";

const TEAM = "team";
/** #1692. Ce que rend la boîte (`list`) : les dernières demandes, et les attentes au-delà. */
export const INBOX_RECENT_LIMIT = 100;
export const INBOX_PENDING_LIMIT = 100;
/**
 * What somebody with no row in `approval_preferences` reads. Only what the safety policy names asks
 * first (paying, deleting, sending, sharing, publishing; see `policy.ts`) unless "Ask before making
 * changes" is on.
 *
 * Escouade (#132) : « Vigilance renforcée » (`enabled`) vient du déploiement,
 * OPENBOT_ASK_BEFORE_CHANGES_DEFAULT (`askBeforeChangesDefault` de `config.ts`), dans les deux
 * éditions et aux deux lectures : l'interrupteur et la file des demandes (`enabled`), la décision
 * (`preferences`). Lue au moment de la lecture, jamais écrite : une ligne ne naît que d'un choix de
 * la personne, et elle reprend alors la valeur lue à ce moment (`setPreferences`). Changer la
 * variable ne touche donc plus une personne qui a sa ligne.
 */
const defaultPreferences = (
  askBeforeChanges: boolean,
): ApprovalPreferences => ({
  enabled: askBeforeChanges,
  autoReview: false,
  hostCommands: "ask",
});
const DEFAULT_TEAM: ApprovalTeamSettings = {
  enforceAutoReview: false,
  customRulesEnabled: true,
  hostCommandsCap: "allow",
  // Escouade (#177) : aucune catégorie réglée. Chacune vaut alors « Demander à chaque fois », défaut
  // lu par `closedKind` et par l'écran, jamais écrit ici : l'administrateur rouvre une catégorie.
  actionKinds: {},
};

/**
 * A conversation answer still in force: not turned off, and its conversation not deleted. Deleting a
 * conversation ends what was allowed in it, though the soft-deleted row and its thread stay.
 */
const grantInForce = () =>
  and(
    isNull(approvalConversationGrants.revokedAt),
    notExists(
      sql`(select 1 from ${channelThreads} inner join ${channels} on ${channels.id} = ${channelThreads.channelId} where ${channelThreads.threadId} = ${approvalConversationGrants.threadId} and ${channels.deletedAt} is not null)`,
    ),
  );

export function createApprovalStore(
  database: Database,
  options: {
    /** « Vigilance renforcée » pour qui n'a pas de ligne (`DeploymentConfig.askBeforeChangesDefault`). */
    askBeforeChangesDefault?: boolean;
    servicesEnabled?: boolean;
    /** Escouade (#1845) : les organisations Grist de la conversation, lues à l'appel. */
    gristOrganizationsOf?: GristOrganizationsOf;
  } = {},
): ApprovalStore {
  const askBeforeChanges = options.askBeforeChangesDefault === true;
  const owned = (owner: string, id: string) =>
    and(eq(approvalRequests.ownerUserId, owner), eq(approvalRequests.id, id));
  const ruleScope = (action: ApprovalAction) =>
    and(
      eq(approvalRules.ownerUserId, action.actorId),
      eq(approvalRules.botId, action.botId),
      eq(approvalRules.toolRef, action.toolRef),
      eq(approvalRules.effect, action.effect),
      eq(approvalRules.scope, action.scope),
      // One mailbox's saved rule never answers for another, and a call naming none is answered only
      // by a rule that names none.
      action.account
        ? eq(approvalRules.account, action.account)
        : isNull(approvalRules.account),
      eq(approvalRules.behaviour, "allow"),
      isNull(approvalRules.revokedAt),
    );
  async function get(owner: string, id: string): Promise<ApprovalRecord> {
    const [row] = await database
      .select()
      .from(approvalRequests)
      .where(owned(owner, id))
      .limit(1);
    if (!row) throw new ApprovalNotFoundError();
    return row;
  }
  return {
    // Escouade (#1845) : une seule reprise par message du modèle.
    tour: createTourPartage(database, options.gristOrganizationsOf),
    async enabled(owner) {
      const [row] = await database
        .select()
        .from(approvalPreferences)
        .where(eq(approvalPreferences.ownerUserId, owner))
        .limit(1);
      // The same default the policy decides with, so the switch shows what actually happens.
      if (!row) return defaultPreferences(askBeforeChanges).enabled;
      return row.enabled === true;
    },
    async setEnabled(owner, enabled) {
      await database
        .insert(approvalPreferences)
        .values({ ownerUserId: owner, enabled })
        .onConflictDoUpdate({
          target: approvalPreferences.ownerUserId,
          set: { enabled },
        });
    },
    get,
    /*
     * #1692. Les cent dernières demandes, et les demandes encore en attente au-delà : une carte
     * laissée en attente n'expire pas, et la boîte est la seule source de la carte du fil et de la
     * page Validations. Sans elles, cent demandes ouvertes ailleurs faisaient disparaître la carte,
     * et le tour restait suspendu sans que personne puisse répondre. Les attentes ont leur propre
     * limite, de la plus récente à la plus ancienne.
     */
    async list(owner) {
      const [recentes, attentes] = await Promise.all([
        database
          .select()
          .from(approvalRequests)
          .where(eq(approvalRequests.ownerUserId, owner))
          .orderBy(desc(approvalRequests.createdAt))
          .limit(INBOX_RECENT_LIMIT),
        database
          .select()
          .from(approvalRequests)
          .where(
            and(
              eq(approvalRequests.ownerUserId, owner),
              eq(approvalRequests.status, "pending"),
            ),
          )
          .orderBy(desc(approvalRequests.createdAt))
          .limit(INBOX_PENDING_LIMIT),
      ]);
      // Hors des cent dernières, une attente est au plus aussi récente que la plus ancienne
      // d'entre elles : à la suite, l'ordre reste du plus récent au plus ancien.
      const vues = new Set(recentes.map(({ id }) => id));
      return [...recentes, ...attentes.filter(({ id }) => !vues.has(id))];
    },
    // Escouade (#524, point 4) : voir `servedLike` (./types.ts).
    async servedLike(owner, key) {
      return database
        .select()
        .from(approvalRequests)
        .where(
          and(
            eq(approvalRequests.ownerUserId, owner),
            eq(approvalRequests.actionDigest, key.actionDigest),
            // Le prédicat de l'index partiel, mot pour mot, pour que le planificateur le prenne.
            sql`${approvalRequests.decision} = 'allow_once'`,
            isNotNull(approvalRequests.result),
            sql`${approvalRequests.action}->>'toolRef' = ${key.toolRef}`,
            sql`${approvalRequests.action}->>'threadId' = ${key.threadId}`,
            ...(key.exceptId ? [ne(approvalRequests.id, key.exceptId)] : []),
          ),
        )
        .orderBy(desc(approvalRequests.createdAt))
        .limit(SERVED_LIKE_LIMIT);
    },
    async open(action, replacesGristRequestId, retrait) {
      // Une consultation ne demande jamais de décision à la personne. Son arrêt peut
      // précéder cette transaction, même si le retrait a déjà parcouru les demandes.
      // Conserver la trace directement retirée, sans instant où elle serait décidable.
      return database.transaction(async (tx) => {
        // A request the policy gate opened was opened because something asked for the person; a
        // saved "always" rule was already weighed there and must not approve it behind that.
        const [rule] =
          retrait || action.policy
            ? []
            : await tx
                .select()
                .from(approvalRules)
                .where(ruleScope(action))
                .limit(1);
        const [opened] = await tx
          .insert(approvalRequests)
          .values({
            id: crypto.randomUUID(),
            ownerUserId: action.actorId,
            runId: action.runId,
            toolCallId: action.toolCallId,
            actionDigest: action.actionDigest,
            action,
            status: retrait ? "denied" : rule ? "approved" : "pending",
            decision: rule ? "allow_always" : null,
            decidedAt: retrait || rule ? sql`now()` : null,
            ...(retrait
              ? { result: { content: retrait, error: retrait } }
              : {}),
          })
          .onConflictDoNothing()
          .returning({ id: approvalRequests.id });
        /*
         * Une seule trace, même si deux ouvertures du même appel se chevauchent.
         *
         * Escouade (#909, onzième lot) : une demande retirée dès son ouverture n'offre aucune
         * décision et n'exécute rien ; elle arrête le collègue IA consulté et rend la main au
         * demandeur (#1180). C'est un geste d'arrêt, comme `withdrawPending` : sa ligne s'écrit au
         * mieux, au journal seulement quand elle manque. Avant, un refus du registre défaisait la
         * demande, et le collègue IA consulté recevait une erreur d'outil au lieu d'être arrêté.
         */
        if (opened && retrait)
          await inscrireAuMieux(tx, {
            eventType: "approval.withdrawn",
            targetType: "approval",
            targetId: opened.id,
            actorUserId: action.actorId,
            initiator: action.continuation?.initiator,
            payload: {
              bot: action.botId,
              tool: action.toolRef,
              reason: retrait,
              ...chaineDe(action),
            },
          });
        if (opened && replacesGristRequestId)
          await replaceLegacyGristUpdate(tx, action, replacesGristRequestId);
        const [row] = await tx
          .select()
          .from(approvalRequests)
          .where(
            and(
              eq(approvalRequests.ownerUserId, action.actorId),
              eq(approvalRequests.runId, action.runId),
              eq(approvalRequests.toolCallId, action.toolCallId),
            ),
          )
          .limit(1);
        if (!row) throw new ApprovalNotFoundError();
        if (
          row.action.gristClosedByOperator !== undefined ||
          row.actionDigest !== action.actionDigest ||
          (action.toolRef === GRIST_ADD &&
            (!verifiedAddScope(row.action) ||
              row.action.actionDigest !== action.actionDigest ||
              row.action.threadId !== action.threadId ||
              row.action.sourceThreadId !== action.sourceThreadId)) ||
          gristModeChanged(row.action, action) ||
          (row.action.toolRef === GRIST_UPDATE &&
            unverifiedGristHistory(row.status, row.action))
        )
          throw new ApprovalRefusedError(
            personError("approval.action_changed"),
          );
        return row;
      });
    },
    async decide(owner, id, decision, parolesDepuis = 0) {
      return database.transaction(async (tx) => {
        const [request] = await tx
          .select()
          .from(approvalRequests)
          .where(owned(owner, id))
          .for("update")
          .limit(1);
        if (!request) throw new ApprovalNotFoundError();
        if (request.status !== "pending")
          throw new ApprovalRefusedError(
            personError("approval.already_decided"),
          );
        // Un onglet resté ouvert avant la mise à jour ne peut plus décider
        // d'une proposition dont l'organisation est invérifiable.
        if (
          (request.action.toolRef === GRIST_UPDATE &&
            Boolean(options.servicesEnabled) !==
              (request.action.gristOrganizationId !== undefined)) ||
          (request.action.toolRef === GRIST_ADD &&
            verifiedAddScope(request.action)?.mode !==
              (options.servicesEnabled ? "services" : "instance"))
        )
          throw new ApprovalRefusedError(
            personError("approval.no_longer_available"),
          );
        const handOff = request.action.policy?.behaviour === "hand_off";
        if (handOff && decision !== "handled" && decision !== "deny")
          throw new ApprovalRefusedError(personError("approval.handed_off"));
        if (!handOff && decision === "handled")
          throw new ApprovalRefusedError(
            personError("approval.not_handed_off"),
          );
        if (
          (decision === "allow_always" || decision === "allow_conversation") &&
          !offersStandingRule(request.action)
        )
          // Escouade : une carte fermée vient d'une catégorie sensible (fermée par défaut depuis #177,
          // ou par l'administrateur), d'une règle d'équipe qui
          // demande (#132) ou « Agir si c'est déjà autorisé » (#158), d'une règle personnelle qui bat
          // ces réponses ou de règles personnelles désactivées (#169), d'une action qui demande à
          // chaque fois ou de la lecture web après un contenu tiers. La phrase ne nomme donc pas
          // l'administrateur.
          throw new ApprovalRefusedError(
            personError(
              request.action.policy?.closed
                ? "approval.asks_every_time"
                : "approval.task_asks_every_change",
            ),
          );
        // The kind the card was for, so the answer reaches later actions of that kind and no other.
        const kind = request.action.policy?.kind ?? null;
        if (decision === "allow_always")
          await tx.insert(approvalRules).values({
            id: crypto.randomUUID(),
            ownerUserId: owner,
            botId: request.action.botId,
            toolRef: request.action.toolRef,
            effect: request.action.effect,
            scope: request.action.scope,
            account: request.action.account ?? null,
            kind,
          });
        if (decision === "allow_conversation")
          await tx.insert(approvalConversationGrants).values({
            id: crypto.randomUUID(),
            ownerUserId: owner,
            threadId: request.action.threadId,
            approvalId: id,
            botId: request.action.botId,
            toolRef: request.action.toolRef,
            effect: request.action.effect,
            scope: request.action.scope,
            account: request.action.account ?? null,
            kind,
          });
        const [updated] = await tx
          .update(approvalRequests)
          .set({
            decision,
            status: decision === "deny" ? "denied" : "approved",
            decidedAt: sql`now()`,
            ...(decision === "deny" && parolesDepuis > 0
              ? {
                  action: {
                    ...request.action,
                    userTurns: (request.action.userTurns ?? 0) + parolesDepuis,
                  },
                }
              : {}),
          })
          .where(owned(owner, id))
          .returning();
        if (!updated) throw new ApprovalNotFoundError();
        const decidee: AuditEventInput = {
          eventType: "approval.person_decided",
          targetType: "approval",
          targetId: id,
          actorUserId: owner,
          payload: {
            decidedBy: "person",
            decision,
            bot: request.action.botId,
            tool: request.action.toolRef,
            /*
             * Escouade (#818) : la portée masquée comme le sujet (#803), au registre seulement. Pour
             * un fichier, c'est le dossier de son chemin, que la carte masque dans le chemin. La règle
             * ou l'accord enregistré plus haut garde la portée entière : c'est sa clé.
             */
            scope: maskSecretsInText(request.action.scope),
            ...targetSubject(request.action.target),
            // Escouade (#83) : la décision reste dans la chaîne de la demande qui l'a demandée.
            ...chaineDe(request.action),
          },
        };
        /*
         * Escouade (#909, onzième lot) : autoriser, ou dire « Je l'ai fait moi-même », est un
         * changement, écrit avec sa ligne ou pas du tout : l'action part, ou le collègue IA continue
         * comme si elle était faite. Refusé par le registre (503 `audit.write_failed`), aucun accord
         * ni aucune règle n'est gardé, et la demande attend toujours. Avant, rien n'était fait non
         * plus, mais la route répondait 500.
         *
         * Refuser est un geste d'arrêt : « Non » n'exécute rien, il retire l'action. Il se fait même
         * registre en panne, ses lignes au mieux et comptées. Défait, il laisserait la demande en
         * attente, et le « Non » de la personne ne retiendrait rien : la vigilance relâchée ou une
         * règle posée ensuite retirerait la demande, et le collègue IA referait l'action sans la
         * redemander, quand un refus enregistré l'arrête (`findEquivalent`, ./service.ts).
         */
        let manquees = 0;
        if (decision === "deny") {
          manquees += (await inscrireAuMieux(tx, decidee)).notRecorded ?? 0;
          /*
           * The action's own row for a denial, beside the decision and in the same transaction, so it
           * is written once. Without it the trail held only the decision: the action itself read as
           * nothing, or, from the code that asked, as allowed, and the Blocked view never showed it.
           */
          if (request.action.declined)
            manquees +=
              (
                await inscrireAuMieux(tx, {
                  ...request.action.declined,
                  payload: {
                    ...request.action.declined.payload,
                    ...chaineDe(request.action),
                  },
                })
              ).notRecorded ?? 0;
        } else await inscrire(tx, decidee);
        await tx
          .insert(workItems)
          .values({
            kind: "approval.resume",
            key: id,
            payload: { ownerUserId: owner, approvalId: id },
          })
          .onConflictDoNothing();
        await tx.execute(
          sql`select pg_notify('openbot_work_offered', 'approval.resume')`,
        );
        return { ...updated, ...(manquees ? { notRecorded: manquees } : {}) };
      });
    },
    async consume(owner, id, digest) {
      return database.transaction(async (tx) => {
        const [request] = await tx
          .select()
          .from(approvalRequests)
          .where(owned(owner, id))
          .for("update")
          .limit(1);
        if (!request) throw new ApprovalNotFoundError();
        if (request.actionDigest !== digest)
          throw new ApprovalRefusedError(
            personError("approval.action_changed"),
          );
        // #1095 : le refus peut déjà être enregistré alors que la reprise
        // continue le fil. Vérifier les deux sous le verrou de la demande.
        if (request.status !== "approved" || request.result !== null)
          return false;
        if (request.decision === "allow_always") {
          const [rule] = await tx
            .select()
            .from(approvalRules)
            .where(ruleScope(request.action))
            .for("share")
            .limit(1);
          if (!rule) return false;
        }
        // Turned off before it ran: not carried out, as a revoked "Always allow" is not.
        if (request.decision === "allow_conversation") {
          const [grant] = await tx
            .select({ id: approvalConversationGrants.id })
            .from(approvalConversationGrants)
            .where(
              and(
                eq(approvalConversationGrants.approvalId, id),
                isNull(approvalConversationGrants.revokedAt),
              ),
            )
            .limit(1);
          if (!grant) return false;
        }
        const rows = await tx
          .update(approvalRequests)
          .set({ status: "consumed", consumedAt: sql`now()` })
          .where(and(owned(owner, id), eq(approvalRequests.status, "approved")))
          .returning({ id: approvalRequests.id });
        return rows.length === 1;
      });
    },
    // Escouade (#458) : l'accord à usage unique, utilisé par un seul appel. Voir `useOnce` (./types.ts).
    async useOnce(owner, id, call, usable) {
      return database.transaction(async (tx) => {
        const [request] = await tx
          .select()
          .from(approvalRequests)
          .where(owned(owner, id))
          .for("update")
          .limit(1);
        if (!request || !usable(request)) return "unusable";
        const by = request.action.accordUtilisePar;
        if (by)
          return by.runId === call.runId && by.toolCallId === call.toolCallId
            ? "same"
            : "other";
        const action: ApprovalAction = {
          ...request.action,
          accordUtilisePar: { runId: call.runId, toolCallId: call.toolCallId },
        };
        await tx
          .update(approvalRequests)
          .set({ action })
          .where(owned(owner, id));
        return "claimed";
      });
    },
    async saveResult(owner, id, result, expectedStatus) {
      const rows = await database
        .update(approvalRequests)
        // Escouade (#1928) : l'action est faite ; son résultat refusé, elle finissait « peut-être faite ».
        .set({ result: pourPostgres(result) })
        .where(
          and(
            owned(owner, id),
            isNull(approvalRequests.result),
            expectedStatus
              ? eq(approvalRequests.status, expectedStatus)
              : undefined,
          ),
        )
        .returning({ id: approvalRequests.id });
      if (!rows.length) await get(owner, id);
      return rows.length > 0;
    },
    async finish(owner, id) {
      const rows = await database
        .update(approvalRequests)
        .set({ status: "completed", completedAt: sql`now()` })
        .where(owned(owner, id))
        .returning({ id: approvalRequests.id });
      if (!rows.length) throw new ApprovalNotFoundError();
    },
    async rules(owner) {
      return database
        .select()
        .from(approvalRules)
        .where(
          and(
            eq(approvalRules.ownerUserId, owner),
            isNull(approvalRules.revokedAt),
          ),
        )
        .orderBy(desc(approvalRules.createdAt));
    },
    policy: createPolicyStore(database, askBeforeChanges),
    /*
     * A check-in task's conversation, found by the thread an action names: the task's own turn, the
     * turn an approval carries on, and the person replying there all run in that thread. Started from
     * a check-in, so it is work the person did not write out themselves, and every step in it asks
     * but a read of their own connected app (see `gate` in approvals/service.ts).
     */
    async asksEveryChange(owner, threadId) {
      return inCheckInTask(database, owner, threadId);
    },
    /*
     * Escouade (#909, onzième lot) : révoquer une de ses règles suit `revokeTeamRule`. Une règle qui
     * autorise : un geste d'arrêt, fait même registre en panne, sa ligne au mieux et comptée. Une
     * règle qui demande, laisse la main ou n'autorise que ce qui est demandé retenait une action :
     * un changement, écrit avec sa ligne ou refusé. Avant, aucune ligne ne s'écrivait.
     */
    async revoke(owner, id) {
      const { event, autorisait } = await database.transaction(async (tx) => {
        const [row] = await tx
          .update(approvalRules)
          .set({ revokedAt: sql`now()` })
          .where(
            and(
              eq(approvalRules.ownerUserId, owner),
              eq(approvalRules.id, id),
              isNull(approvalRules.revokedAt),
            ),
          )
          .returning();
        if (!row) throw new ApprovalNotFoundError();
        const event: AuditEventInput = {
          eventType: "approval.rule_changed",
          targetType: "approval_rule",
          targetId: id,
          actorUserId: owner,
          payload: {
            change: "revoked",
            layer: "personal",
            rule: {
              botId: row.botId,
              toolRef: row.toolRef,
              effect: row.effect,
              // Escouade (#818) : une règle « Toujours ici » garde la portée entière de l'action, sa
              // clé, que la ligne de la carte masque : masquée ici de même.
              scope: maskSecretsInText(row.scope),
              behaviour: row.behaviour,
              ...(row.kind ? { kind: row.kind } : {}),
            },
          },
        };
        const autorisait = row.behaviour === "allow";
        if (!autorisait) await inscrire(tx, event);
        return { event, autorisait };
      });
      return autorisait ? arretInscrit(createAuditStore(database), event) : {};
    },
  };
}

/**
 * #1095 : ouvrir la nouvelle carte et fermer son ancienne attente dans la
 * même transaction. Une décision ou un remplacement concurrent l'emporte.
 * Ne jamais remettre l'ancien tour en file : sa continuation contient les
 * valeurs proposées. Comme dans resume-sweep, clore ce qui l'attendait.
 */
async function replaceLegacyGristUpdate(
  tx: ApprovalTransaction,
  action: ApprovalAction,
  id: string,
) {
  if (action.toolRef !== GRIST_UPDATE || !action.equivalence)
    throw new ApprovalRefusedError(personError("approval.action_changed"));
  const reason =
    "La demande de modification Grist a été remplacée avant toute décision. Aucune modification n'a été envoyée.";
  const [closed] = await tx
    .update(approvalRequests)
    .set({
      status: "completed",
      decidedAt: sql`now()`,
      completedAt: sql`now()`,
      result: { content: reason, error: reason },
    })
    .where(
      and(
        eq(approvalRequests.id, id),
        eq(approvalRequests.ownerUserId, action.actorId),
        eq(approvalRequests.status, "pending"),
        isNull(approvalRequests.decision),
        isNull(approvalRequests.result),
        isNull(approvalRequests.consumedAt),
        sql`${approvalRequests.action}->>'toolRef' = ${GRIST_UPDATE}`,
        action.gristOrganizationId === undefined
          ? sql`${approvalRequests.action}->>'gristOrganizationId' IS NOT NULL`
          : sql`${approvalRequests.action}->>'gristOrganizationId' IS NULL`,
        sql`${approvalRequests.action}->>'threadId' = ${action.threadId}`,
        sql`${approvalRequests.action}->>'equivalence' = ${action.equivalence}`,
      ),
    )
    .returning({ action: approvalRequests.action });
  if (!closed)
    throw new ApprovalRefusedError(personError("approval.already_decided"));
  const stopped = {
    status: "skipped" as const,
    error: reason,
    waiting: null,
    finishedAt: sql`now()`,
  };
  await tx
    .update(routineRuns)
    .set(stopped)
    .where(
      and(
        eq(routineRuns.status, "waiting"),
        sql`${routineRuns.waiting}->>'approvalId' = ${id}`,
      ),
    );
  await tx
    .update(responsibilityRuns)
    .set({ ...stopped, continuation: null })
    .where(
      and(
        eq(responsibilityRuns.status, "waiting"),
        sql`${responsibilityRuns.waiting}->>'approvalId' = ${id}`,
      ),
    );
  await tx
    .update(groupMessages)
    .set({
      status: "failed",
      text: "Cette demande de validation a été remplacée.",
      details: {},
    })
    .where(
      and(
        eq(groupMessages.status, "waiting"),
        eq(groupMessages.ownerUserId, action.actorId),
        sql`${groupMessages.details}->>'approvalId' = ${id}`,
      ),
    );
  /*
   * Escouade (#909, onzième lot) : remplacer une carte par une autre est un changement, fait entier
   * ou pas du tout. Refusé par le registre, l'ancienne attend toujours, la nouvelle n'est pas
   * ouverte, et l'erreur le dit (`TraceRefuseeError`) au lieu de porter la requête.
   */
  await inscrire(tx, {
    eventType: "approval.withdrawn",
    targetType: "approval",
    targetId: id,
    actorUserId: action.actorId,
    payload: {
      bot: closed.action.botId,
      tool: GRIST_UPDATE,
      reason,
      ...chaineDe(closed.action),
    },
  });
}

/** A team rule as the trail records it: what it matches and does, without its bookkeeping. */
function ruleRow(rule: typeof approvalTeamRules.$inferSelect) {
  return {
    id: rule.id,
    botId: rule.botId,
    toolRef: rule.toolRef,
    effect: rule.effect,
    scope: rule.scope,
    behaviour: rule.behaviour,
  };
}

/** The team rules in force, as the trail records them before and after a save. */
async function teamRuleRows(executor: Database) {
  if (currentEdition() === "personal") return [];
  const rows = await executor
    .select()
    .from(approvalTeamRules)
    .where(isNull(approvalTeamRules.revokedAt))
    .orderBy(desc(approvalTeamRules.createdAt));
  return rows.map(ruleRow);
}

/**
 * Escouade (#909, neuvième lot) : la ligne d'un changement des règles d'équipe, sur la transaction qui
 * le fait (`trace-obligatoire.ts`).
 *
 * - **Stricte** : poser des règles d'équipe, et en révoquer pour une mise à jour d'une fiche du
 *   catalogue. Un refus du registre se lève en `TraceRefuseeError`, qui défait la transaction : la
 *   route du catalogue répond 503 `audit.write_failed`, et rien n'est installé ni changé. Avant, la
 *   transaction était défaite de même, mais l'erreur brute de la base faisait répondre 500.
 * - **Au mieux** : révoquer les règles d'un collègue IA qu'on supprime (`catalogue/retrait.ts`, dans
 *   la transaction de `softDelete`). Supprimer un collègue IA est un geste d'arrêt, qui se fait même
 *   registre en panne. La ligne s'écrit sur un point de sauvegarde : refusée, seul ce point est défait,
 *   la suppression et la révocation se font, et la ligne manquée part au journal du serveur
 *   (`approval-audit-write-failed`, sans la requête). Avant, le refus défaisait toute la suppression.
 */
async function inscrireLesRegles(
  tx: ApprovalTransaction,
  event: AuditEventInput,
  trace: "stricte" | "au mieux",
): Promise<void> {
  if (trace === "stricte") await inscrire(tx, event);
  else await inscrireAuMieux(tx, event);
}

/**
 * La ligne d'un geste d'arrêt écrit dans la même transaction que lui, sur un point de sauvegarde :
 * refusée, seul ce point est défait, le geste se fait, et la ligne manquée part au journal du serveur
 * (`approval-audit-write-failed`, sans la requête). Écrite, elle est validée avec le geste, jamais
 * sans lui.
 */
async function inscrireAuMieux(
  tx: ApprovalTransaction,
  event: AuditEventInput,
): Promise<LigneManquee> {
  const surUnPointDeSauvegarde: AuditStore = {
    insert: (ligne) =>
      tx.transaction((point) =>
        createAuditStore(point as unknown as Database).insert(ligne),
      ),
  };
  return arretInscrit(surUnPointDeSauvegarde, event);
}

/**
 * Several team rules written as one change on a transaction the caller holds, with one row on the
 * trail: what `createTeamRules` does inside the transaction it opens, or inside the caller's.
 */
async function writeTeamRules(
  tx: ApprovalTransaction,
  by: string,
  inputs: readonly ApprovalRuleInput[],
  authoring?: ApprovalRuleAuthoring,
  context: Record<string, unknown> = {},
) {
  const executor = tx as unknown as Database;
  const before = await teamRuleRows(executor);
  const rows = inputs.length
    ? await tx
        .insert(approvalTeamRules)
        .values(
          inputs.map((input) => ({
            id: crypto.randomUUID(),
            createdBy: by,
            ...input,
          })),
        )
        .returning()
    : [];
  const after = await teamRuleRows(executor);
  await inscrireLesRegles(
    tx,
    {
      eventType: "approval.rule_changed",
      targetType: "approval_rule",
      targetId: TEAM,
      actorUserId: by,
      payload: {
        // Escouade (#98) : d'où viennent ces règles, quand l'appelant le dit (une fiche du catalogue).
        // En premier : il ne remplace aucun des champs qui suivent.
        ...context,
        change: "created",
        layer: "team",
        added: rows.map(ruleRow),
        before,
        after,
        ...(authoring ? { authoring } : {}),
      },
    },
    "stricte",
  );
  return rows;
}

/**
 * Escouade (#97, spec 02 §2) : révoquer des règles d'équipe nommées par leur identifiant, dans la
 * transaction de l'appelant, avec une seule ligne au registre. Celles de `catalogue_installs.rule_ids`
 * quand on supprime le collègue qu'une fiche a installé (`catalogue/retrait.ts`, dans la transaction
 * de `softDelete`) : `bot_id` n'est pas une clé étrangère, et sans cette révocation les règles
 * resteraient en vigueur sur un identifiant que plus rien ne montre.
 *
 * Une règle déjà révoquée, à la main à l'écran Validations par exemple, n'est pas touchée et ne
 * compte pas. Rien de révoqué, rien au registre. Rend les identifiants révoqués.
 *
 * Escouade (#909, neuvième lot) : `trace` dit comment s'écrit la ligne (`inscrireLesRegles`). Stricte
 * pour une mise à jour d'une fiche, un changement ; au mieux pour la suppression d'un collègue IA, un
 * geste d'arrêt.
 */
export async function revokeTeamRulesWithin(
  tx: ApprovalTransaction,
  by: string,
  ids: readonly string[],
  context: Record<string, unknown> = {},
  trace: "stricte" | "au mieux" = "stricte",
): Promise<string[]> {
  if (ids.length === 0) return [];
  const executor = tx as unknown as Database;
  const before = await teamRuleRows(executor);
  const revoked = await tx
    .update(approvalTeamRules)
    .set({ revokedAt: sql`now()` })
    .where(
      and(
        inArray(approvalTeamRules.id, [...ids]),
        isNull(approvalTeamRules.revokedAt),
      ),
    )
    .returning({ id: approvalTeamRules.id });
  if (revoked.length === 0) return [];
  const after = await teamRuleRows(executor);
  await inscrireLesRegles(
    tx,
    {
      eventType: "approval.rule_changed",
      targetType: "approval_rule",
      targetId: TEAM,
      actorUserId: by,
      payload: {
        change: "revoked",
        layer: "team",
        revoked: revoked.map(({ id }) => id),
        ...context,
        before,
        after,
      },
    },
    trace,
  );
  return revoked.map(({ id }) => id);
}

/*
 * Escouade (#909, dixième lot) : ce qu'un geste des validations ouvre ou ferme, selon la règle de
 * #549. Un réglage, une règle ou un accord qui laisse un collègue IA agir avec moins de questions
 * ouvre : c'est un changement, écrit avec sa ligne sur sa transaction, ou refusé (503
 * `audit.write_failed`). Un geste qui ne fait que fermer est un geste d'arrêt : il se fait même
 * registre en panne, sa ligne au mieux (`approval-audit-write-failed`), comptée dans la réponse
 * (`notRecorded`). Un enregistrement qui ferme et ouvre à la fois se fait entier ou pas du tout,
 * comme un lot de permissions (#909, premier lot).
 */

/** Du plus ouvert au plus fermé : les commandes de l'ordinateur de la personne (`HOST_RANK`). */
const RANG_DES_COMMANDES: Record<HostCommandPolicy, number> = {
  allow: 0,
  ask: 1,
  never: 2,
};
/** Du plus ouvert au plus fermé : ce que l'administrateur laisse faire pour une catégorie. */
const RANG_DES_CATEGORIES: Record<ActionKindPolicy, number> = {
  open: 0,
  ask: 1,
  hand_off: 2,
};
/**
 * Du plus ouvert au plus fermé : ce que fait une règle (`RANK` de ./policy). « N'autoriser que ce
 * qui est demandé » retient une action que le défaut laisserait passer : la révoquer peut ouvrir.
 */
const RANG_DES_REGLES: Record<RuleBehaviour, number> = {
  allow: 0,
  pre_approved: 1,
  ask: 2,
  hand_off: 3,
};

/** Des réglages d'une personne qui ouvrent : moins de vigilance, de relecture, ou de commandes demandées. */
function preferencesOuvrent(
  avant: ApprovalPreferences,
  apres: ApprovalPreferences,
): boolean {
  return (
    (avant.enabled && !apres.enabled) ||
    (avant.autoReview && !apres.autoReview) ||
    RANG_DES_COMMANDES[apres.hostCommands] <
      RANG_DES_COMMANDES[avant.hostCommands]
  );
}

/**
 * Des réglages de l'équipe qui ouvrent : la relecture automatique plus imposée, le plafond des
 * commandes relevé, une catégorie rouverte, et les règles personnelles des membres, rendues comme
 * coupées. Rendues, leurs autorisations reprennent effet ; coupées, leurs retenues tombent aussi
 * (« Demander », « Vous laisser la main », « Agir si c'est déjà autorisé »), que `decideLayers`
 * (./policy) écarte avec elles. Une catégorie que l'administrateur n'a pas réglée vaut « Demander à
 * chaque fois » (`DEFAULT_ACTION_KIND_POLICY`, #177).
 */
function reglagesDEquipeOuvrent(
  avant: ApprovalTeamSettings,
  apres: ApprovalTeamSettings,
): boolean {
  const rang = (settings: ApprovalTeamSettings, kind: string) =>
    RANG_DES_CATEGORIES[
      (settings.actionKinds as Record<string, ActionKindPolicy | undefined>)[
        kind
      ] ?? DEFAULT_ACTION_KIND_POLICY
    ];
  const categories = new Set<string>([
    ...ACTION_KINDS,
    ...Object.keys(avant.actionKinds),
    ...Object.keys(apres.actionKinds),
  ]);
  return (
    (avant.enforceAutoReview && !apres.enforceAutoReview) ||
    avant.customRulesEnabled !== apres.customRulesEnabled ||
    RANG_DES_COMMANDES[apres.hostCommandsCap] <
      RANG_DES_COMMANDES[avant.hostCommandsCap] ||
    [...categories].some((kind) => !(rang(apres, kind) >= rang(avant, kind)))
  );
}

/**
 * Une règle modifiée qui ne fait que se resserrer : les mêmes collègues IA, outils, effets et cibles,
 * et un comportement plus fermé. Toute autre modification est un changement, même quand elle
 * resserre aussi : comparer deux cibles demanderait de comparer leurs motifs, et une comparaison qui
 * se tromperait laisserait passer un élargissement sans trace. Pour fermer d'un coup, révoquer une
 * règle qui autorise est un geste d'arrêt.
 */
function regleResserree(
  avant: Pick<
    ApprovalRuleInput,
    "botId" | "toolRef" | "effect" | "scope" | "behaviour"
  >,
  apres: Pick<
    ApprovalRuleInput,
    "botId" | "toolRef" | "effect" | "scope" | "behaviour"
  >,
): boolean {
  return (
    avant.botId === apres.botId &&
    avant.toolRef === apres.toolRef &&
    avant.effect === apres.effect &&
    avant.scope === apres.scope &&
    RANG_DES_REGLES[apres.behaviour] > RANG_DES_REGLES[avant.behaviour]
  );
}

/**
 * La ligne d'un geste d'arrêt des validations, après lui, au mieux (`auMieux`). Manquée, elle part au
 * journal du serveur sans la requête, et la réponse la compte. `inscrireAuMieux` l'écrit dans la
 * transaction du geste.
 */
async function arretInscrit(
  audit: AuditStore,
  event: AuditEventInput,
): Promise<LigneManquee> {
  return (await auMieux(audit, "approval-audit-write-failed", event))
    ? {}
    : { notRecorded: 1 };
}

/** La ligne stricte d'un changement des validations, sur sa transaction (`inscription`). */
function inscrire(tx: ApprovalTransaction, event: AuditEventInput) {
  return inscription(createAuditStore(tx as unknown as Database), () => event)(
    tx,
    undefined,
  );
}

function createPolicyStore(
  database: Database,
  askBeforeChanges: boolean,
): ApprovalPolicyStore {
  const audit = createAuditStore(database);
  /*
   * Escouade (#909, dixième lot) : lus sur la transaction du changement, la ligne verrouillée,
   * pour comparer ce qu'il change à ce qui est en vigueur au moment où il l'écrit.
   */
  const preferences = async (
    owner: string,
    executor: Database | ApprovalTransaction = database,
    verrou = false,
  ): Promise<ApprovalPreferences> => {
    const lecture = executor
      .select()
      .from(approvalPreferences)
      .where(eq(approvalPreferences.ownerUserId, owner))
      .limit(1);
    const [row] = verrou ? await lecture.for("update") : await lecture;
    return row
      ? {
          enabled: row.enabled,
          autoReview: row.autoReview,
          hostCommands: row.hostCommands,
        }
      : defaultPreferences(askBeforeChanges);
  };
  const teamSettings = async (
    executor: Database | ApprovalTransaction = database,
    verrou = false,
  ): Promise<ApprovalTeamSettings> => {
    // No team, and no screen for these: a team deployment's values are not read.
    if (currentEdition() === "personal") return { ...DEFAULT_TEAM };
    const lecture = executor
      .select()
      .from(approvalTeamSettings)
      .where(eq(approvalTeamSettings.id, TEAM))
      .limit(1);
    const [row] = verrou ? await lecture.for("update") : await lecture;
    return row
      ? {
          enforceAutoReview: row.enforceAutoReview,
          customRulesEnabled: row.customRulesEnabled,
          hostCommandsCap: row.hostCommandsCap,
          actionKinds: row.actionKinds ?? {},
        }
      : { ...DEFAULT_TEAM };
  };
  return {
    preferences: (owner) => preferences(owner),
    /*
     * Escouade (#909, dixième lot) : relâcher la vigilance, couper la relecture automatique ou
     * autoriser davantage de commandes ouvre, et s'écrit avec sa ligne ; ne faire que fermer est un
     * geste d'arrêt, fait même registre en panne. Avant, la ligne s'écrivait après coup : registre
     * en panne, la route répondait 500 pour un réglage fait.
     */
    async setPreferences(owner, input) {
      const fait = await database.transaction(async (tx) => {
        const current = await preferences(owner, tx, true);
        const next = { ...current, ...input };
        await tx
          .insert(approvalPreferences)
          .values({ ownerUserId: owner, ...next })
          .onConflictDoUpdate({
            target: approvalPreferences.ownerUserId,
            set: next,
          });
        // On the trail like team settings: turning "ask before making changes" off is a governance
        // change, and without a row nobody could say when or by whom it happened.
        const event: AuditEventInput = {
          eventType: "approval.settings_changed",
          targetType: "approval_settings",
          targetId: owner,
          actorUserId: owner,
          payload: { changed: input, settings: next, layer: "personal" },
        };
        const ouvre = preferencesOuvrent(current, next);
        if (ouvre) await inscrire(tx, event);
        return { next, event, ouvre };
      });
      if (fait.ouvre) return fait.next;
      return { ...fait.next, ...(await arretInscrit(audit, fait.event)) };
    },
    teamSettings: () => teamSettings(),
    /*
     * Escouade (#909, dixième lot) : rouvrir une catégorie, rendre ou couper les règles personnelles
     * des membres, relever le plafond des commandes ou ne plus imposer la relecture automatique
     * ouvre, et s'écrit avec sa ligne, avec tout ce que le même enregistrement ferme ; ne faire que
     * fermer est un geste d'arrêt.
     */
    async setTeamSettings(by, input) {
      const fait = await database.transaction(async (tx) => {
        const current = await teamSettings(tx, true);
        // One kind at a time: a change to one leaves the others as the admin set them.
        const next = {
          ...current,
          ...input,
          actionKinds: { ...current.actionKinds, ...input.actionKinds },
        };
        await tx
          .insert(approvalTeamSettings)
          .values({ id: TEAM, ...next, updatedBy: by })
          .onConflictDoUpdate({
            target: approvalTeamSettings.id,
            set: { ...next, updatedBy: by, updatedAt: sql`now()` },
          });
        const event: AuditEventInput = {
          eventType: "approval.settings_changed",
          targetType: "approval_settings",
          targetId: TEAM,
          actorUserId: by,
          payload: { changed: input, settings: next },
        };
        const ouvre = reglagesDEquipeOuvrent(current, next);
        if (ouvre) await inscrire(tx, event);
        return { next, event, ouvre };
      });
      if (fait.ouvre) return fait.next;
      return { ...fait.next, ...(await arretInscrit(audit, fait.event)) };
    },
    async teamRules() {
      if (currentEdition() === "personal") return [];
      return database
        .select()
        .from(approvalTeamRules)
        .where(isNull(approvalTeamRules.revokedAt))
        .orderBy(desc(approvalTeamRules.createdAt));
    },
    /*
     * Escouade (#909, dixième lot) : poser une règle, personnelle ou d'équipe, est un changement,
     * quel que soit ce qu'elle fait : la règle et sa ligne s'écrivent dans une même transaction, ou
     * pas du tout. Avant, la ligne s'écrivait après la règle posée.
     */
    async createRule(owner, input) {
      return database.transaction(async (tx) => {
        const [row] = await tx
          .insert(approvalRules)
          .values({ id: crypto.randomUUID(), ownerUserId: owner, ...input })
          .returning();
        if (!row) throw new ApprovalNotFoundError();
        await inscrire(tx, {
          eventType: "approval.rule_changed",
          targetType: "approval_rule",
          targetId: row.id,
          actorUserId: owner,
          payload: { change: "created", layer: "personal", rule: input },
        });
        return row;
      });
    },
    async createTeamRule(by, input) {
      return database.transaction(async (tx) => {
        const executor = tx as unknown as Database;
        const before = await teamRuleRows(executor);
        const [row] = await tx
          .insert(approvalTeamRules)
          .values({ id: crypto.randomUUID(), createdBy: by, ...input })
          .returning();
        if (!row) throw new ApprovalNotFoundError();
        await inscrire(tx, {
          eventType: "approval.rule_changed",
          targetType: "approval_rule",
          targetId: row.id,
          actorUserId: by,
          payload: {
            change: "created",
            layer: "team",
            rule: input,
            before,
            after: await teamRuleRows(executor),
          },
        });
        return row;
      });
    },
    /*
     * One save, one row on the trail: the rules a description was written into are added together or
     * not at all, and the row says who saved them, the team rules either side, and the sentence.
     */
    async createTeamRules(by, inputs, authoring, within, context) {
      // Escouade (#97) : dans la transaction de l'appelant, qui valide ou annule tout ensemble.
      if (within) return writeTeamRules(within, by, inputs, authoring, context);
      return database.transaction((tx) =>
        writeTeamRules(tx, by, inputs, authoring, context),
      );
    },
    async recentRequests(limit) {
      return database
        .select()
        .from(approvalRequests)
        .orderBy(desc(approvalRequests.createdAt))
        .limit(limit);
    },
    async recentRequestsOf(owner, limit) {
      return database
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.ownerUserId, owner))
        .orderBy(desc(approvalRequests.createdAt))
        .limit(limit);
    },
    async reviewerGuidance() {
      // No team and no admin screen: the gate reads none, as it reads no team settings.
      if (currentEdition() === "personal") return null;
      const [row] = await database
        .select({ guidance: approvalTeamSettings.reviewerGuidance })
        .from(approvalTeamSettings)
        .where(eq(approvalTeamSettings.id, TEAM))
        .limit(1);
      return row?.guidance?.trim() || null;
    },
    /*
     * One save, one row on the trail, in the same transaction: the guidance either side and how it
     * was read, so "who told the reviewer this, and in what words" has an answer for as long as the
     * trail is kept. The table only holds the words in force now.
     */
    async setReviewerGuidance(by, change) {
      const after = change.text?.trim() || null;
      return database.transaction(async (tx) => {
        const [current] = await tx
          .select({ guidance: approvalTeamSettings.reviewerGuidance })
          .from(approvalTeamSettings)
          .where(eq(approvalTeamSettings.id, TEAM))
          .limit(1);
        const before = current?.guidance?.trim() || null;
        await tx
          .insert(approvalTeamSettings)
          .values({ id: TEAM, reviewerGuidance: after, updatedBy: by })
          .onConflictDoUpdate({
            target: approvalTeamSettings.id,
            set: {
              reviewerGuidance: after,
              updatedBy: by,
              updatedAt: sql`now()`,
            },
          });
        // Escouade (#909, dixième lot) : un refus du registre se lève en `TraceRefuseeError`, que
        // la route répond 503 `audit.write_failed`. Avant, l'erreur brute faisait répondre 500.
        await inscrire(tx, {
          eventType: "approval.guidance_changed",
          targetType: "approval_settings",
          targetId: TEAM,
          actorUserId: by,
          payload: {
            ...(change.actor ? { actor: change.actor } : {}),
            change: after === null ? "removed" : "saved",
            before,
            after,
            ...(after !== null && change.reading
              ? { reading: change.reading }
              : {}),
          },
        });
        return after;
      });
    },
    /*
     * Escouade (#909, dixième lot) : modifier une règle est un changement, écrit avec sa ligne, sauf
     * quand elle ne fait que se resserrer (`regleResserree`) : un geste d'arrêt, fait même registre
     * en panne. Avant, la ligne s'écrivait après la règle modifiée.
     */
    async updateRule(owner, id, input) {
      const fait = await database.transaction(async (tx) => {
        const scope = and(
          eq(approvalRules.ownerUserId, owner),
          eq(approvalRules.id, id),
          isNull(approvalRules.revokedAt),
        );
        const [current] = await tx
          .select()
          .from(approvalRules)
          .where(scope)
          .for("update")
          .limit(1);
        if (!current) throw new ApprovalNotFoundError();
        const [row] = await tx
          .update(approvalRules)
          .set(input)
          .where(scope)
          .returning();
        if (!row) throw new ApprovalNotFoundError();
        const event: AuditEventInput = {
          eventType: "approval.rule_changed",
          targetType: "approval_rule",
          targetId: id,
          actorUserId: owner,
          payload: { change: "updated", layer: "personal", changed: input },
        };
        const arret = regleResserree(current, row);
        if (!arret) await inscrire(tx, event);
        return { row, event, arret };
      });
      if (!fait.arret) return fait.row;
      return { ...fait.row, ...(await arretInscrit(audit, fait.event)) };
    },
    async updateTeamRule(by, id, input) {
      const fait = await database.transaction(async (tx) => {
        const executor = tx as unknown as Database;
        const scope = and(
          eq(approvalTeamRules.id, id),
          isNull(approvalTeamRules.revokedAt),
        );
        const [current] = await tx
          .select()
          .from(approvalTeamRules)
          .where(scope)
          .for("update")
          .limit(1);
        if (!current) throw new ApprovalNotFoundError();
        const before = await teamRuleRows(executor);
        const [row] = await tx
          .update(approvalTeamRules)
          .set(input)
          .where(scope)
          .returning();
        if (!row) throw new ApprovalNotFoundError();
        const event: AuditEventInput = {
          eventType: "approval.rule_changed",
          targetType: "approval_rule",
          targetId: id,
          actorUserId: by,
          payload: {
            change: "updated",
            layer: "team",
            changed: input,
            before,
            after: await teamRuleRows(executor),
          },
        };
        const arret = regleResserree(current, row);
        if (!arret) await inscrire(tx, event);
        return { row, event, arret };
      });
      if (!fait.arret) return fait.row;
      return { ...fait.row, ...(await arretInscrit(audit, fait.event)) };
    },
    /*
     * Escouade (#909, dixième lot) : révoquer une règle d'équipe qui autorise est un geste d'arrêt,
     * fait même registre en panne, sa ligne au mieux et comptée. Révoquer une règle qui demande,
     * laisse la main ou n'autorise que ce qui est demandé lève une retenue : un changement, écrit
     * avec sa ligne ou refusé. Avant, la ligne s'écrivait après la révocation.
     */
    async revokeTeamRule(by, id) {
      const fait = await database.transaction(async (tx) => {
        const executor = tx as unknown as Database;
        const before = await teamRuleRows(executor);
        const [row] = await tx
          .update(approvalTeamRules)
          .set({ revokedAt: sql`now()` })
          .where(
            and(
              eq(approvalTeamRules.id, id),
              isNull(approvalTeamRules.revokedAt),
            ),
          )
          .returning({
            id: approvalTeamRules.id,
            behaviour: approvalTeamRules.behaviour,
          });
        if (!row) throw new ApprovalNotFoundError();
        const event: AuditEventInput = {
          eventType: "approval.rule_changed",
          targetType: "approval_rule",
          targetId: id,
          actorUserId: by,
          payload: {
            change: "revoked",
            layer: "team",
            before,
            after: await teamRuleRows(executor),
          },
        };
        const arret = row.behaviour === "allow";
        if (!arret) await inscrire(tx, event);
        return { event, arret };
      });
      return fait.arret ? arretInscrit(audit, fait.event) : {};
    },
    async findEquivalent(input) {
      const [row] = await database
        .select()
        .from(approvalRequests)
        .where(
          and(
            eq(approvalRequests.ownerUserId, input.ownerUserId),
            sql`${approvalRequests.action}->>'threadId' = ${input.threadId}`,
            sql`${approvalRequests.action}->>'equivalence' = ${input.equivalence}`,
            sql`${approvalRequests.toolCallId} <> ${input.excludeToolCallId}`,
          ),
        )
        .orderBy(desc(approvalRequests.createdAt))
        .limit(1);
      return row;
    },
    async withdrawPending(owner, reason, match, options = {}) {
      const pending = await database
        .select()
        .from(approvalRequests)
        .where(
          and(
            eq(approvalRequests.ownerUserId, owner),
            eq(approvalRequests.status, "pending"),
          ),
        );
      const withdrawn: string[] = [];
      for (const request of pending.filter((row) => match(row.action))) {
        const done = await database.transaction(async (tx) => {
          const rows = await tx
            .update(approvalRequests)
            .set({
              status: "denied",
              result: { content: reason, error: reason },
              decidedAt: sql`now()`,
            })
            .where(
              and(
                eq(approvalRequests.ownerUserId, owner),
                eq(approvalRequests.id, request.id),
                eq(approvalRequests.status, "pending"),
              ),
            )
            .returning({ id: approvalRequests.id });
          if (!rows.length) return false;
          if (options.resume === false) return true;
          // The waiting conversation resumes with the reason as its result; nothing is executed.
          await tx
            .insert(workItems)
            .values({
              kind: "approval.resume",
              key: request.id,
              payload: { ownerUserId: owner, approvalId: request.id },
            })
            .onConflictDoNothing();
          await tx.execute(
            sql`select pg_notify('openbot_work_offered', 'approval.resume')`,
          );
          return true;
        });
        if (!done) continue;
        withdrawn.push(request.id);
        /*
         * Escouade (#909, dixième lot) : retirer une demande n'exécute rien, c'est un geste d'arrêt.
         * Sa ligne s'écrit au mieux, au journal seulement quand elle manque, sans compte : registre
         * en panne, la demande reste retirée. Après un changement (la vigilance relâchée, une règle
         * qui autorise), celui-ci a sa propre ligne ; avant, la route répondait 500 pour un
         * changement fait. Le retrait des demandes d'un sous-agent qui rend son action n'a que
         * celle-ci.
         */
        await auMieux(audit, "approval-audit-write-failed", {
          eventType: "approval.withdrawn",
          targetType: "approval",
          targetId: request.id,
          actorUserId: owner,
          payload: {
            bot: request.action.botId,
            tool: request.action.toolRef,
            reason,
            ...chaineDe(request.action),
          },
        });
      }
      return withdrawn;
    },
    async conversationGrants(owner, threadId) {
      return database
        .select()
        .from(approvalConversationGrants)
        .where(
          and(
            eq(approvalConversationGrants.ownerUserId, owner),
            eq(approvalConversationGrants.threadId, threadId),
            grantInForce(),
          ),
        );
    },
    async allConversationGrants(owner) {
      return database
        .select()
        .from(approvalConversationGrants)
        .where(
          and(
            eq(approvalConversationGrants.ownerUserId, owner),
            grantInForce(),
          ),
        )
        .orderBy(desc(approvalConversationGrants.createdAt))
        .limit(100);
    },
    /*
     * Escouade (#909, dixième lot) : retirer un accord donné pour une conversation est un geste
     * d'arrêt, fait même registre en panne, sa ligne au mieux et comptée. Avant, la route répondait
     * 500 pour un accord retiré.
     */
    async revokeConversationGrant(owner, id) {
      const [row] = await database
        .update(approvalConversationGrants)
        .set({ revokedAt: sql`now()` })
        .where(
          and(
            eq(approvalConversationGrants.ownerUserId, owner),
            eq(approvalConversationGrants.id, id),
            isNull(approvalConversationGrants.revokedAt),
          ),
        )
        .returning();
      if (!row) throw new ApprovalNotFoundError();
      return arretInscrit(audit, {
        eventType: "approval.rule_changed",
        targetType: "approval_rule",
        targetId: id,
        actorUserId: owner,
        payload: {
          change: "revoked",
          layer: "conversation",
          rule: {
            botId: row.botId,
            toolRef: row.toolRef,
            effect: row.effect,
            // Escouade (#818) : celle de l'action sur la carte de laquelle l'accord a été donné,
            // masquée au registre comme sur la carte. L'accord garde la portée entière, sa clé.
            scope: maskSecretsInText(row.scope),
            ...(row.kind ? { kind: row.kind } : {}),
          },
          threadId: row.threadId,
        },
      });
    },
    async recordDecision(input) {
      await recordAuditEvent(audit, {
        eventType: "approval.evaluated",
        targetType: "approval",
        targetId: input.toolRef,
        actorUserId: input.ownerUserId,
        ...(input.initiator ? { initiator: input.initiator } : {}),
        payload: {
          decidedBy: "policy",
          bot: input.botId,
          tool: input.toolRef,
          effect: input.effect,
          /*
           * Escouade (#818) : la portée masquée comme le sujet (#803), au registre seulement. Pour un
           * fichier, c'est le dossier de son chemin : `exports/api_key=…/rapport.csv` y laissait
           * `exports/api_key=…` en clair. La porte, les règles et les accords la lisent entière.
           */
          scope: maskSecretsInText(input.scope),
          ...targetSubject(input.target),
          outcome: input.outcome,
          ...(input.call ? { call: input.call } : {}),
          // Escouade (#587) : la raison du relecteur reste, la personne seule lit ce texte.
          ...(input.ownerOnly ? { ownerOnly: true } : {}),
        },
      });
    },
  };
}

/** Escouade (#83) : la chaîne gardée avec une demande, pour le `payload` d'une entrée du registre. */
function chaineDe(action: { chaine?: unknown }): { chaine?: string } {
  return estUneChaine(action.chaine) ? { chaine: action.chaine } : {};
}
