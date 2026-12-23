import { randomUUID } from "node:crypto";
import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
} from "drizzle-orm";
import { EST_PARTAGEE } from "../channels/apercu";
import {
  ABANDONNEE,
  AVIS_DU_GROUPE,
  estUnGroupe,
  OBJECTIF_DE_GROUPE,
} from "../channels/hors-du-groupe";
import { reasonWithoutStatement } from "../db/query-failure";
import type { Database } from "../db/client";
import { channelMemberships, channels } from "../db/schema";
import { routines } from "../db/schema/coworker";
import {
  responsibilities,
  responsibilityEvents,
  responsibilityRuns,
  responsibilityTriggers,
} from "../db/schema/responsibilities";
import { workItems } from "../db/schema/work";
import {
  type Ecart,
  type EcartDeLaPersonne,
  passageIllisible,
  passageSauteParce,
} from "../people/ecart";
import { RESPONSIBILITY_RUN_KIND } from "./engine";
import {
  type GoalRepeats,
  parseResponsibilityEvent,
  parseResponsibilityInput,
  parseResponsibilityPatch,
  type Responsibility,
  ResponsibilityGroupError,
  ResponsibilityNotFoundError,
  ResponsibilityRefusedError,
  ResponsibilityRunOpenError,
  type ResponsibilityStore,
  ResponsibilityWaitingError,
  routineRunsGoal,
  whyItRepeats,
} from "./types";

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Connection = Database | Transaction;
export type ResponsibilityTargetResolver = (
  ownerUserId: string,
  agentId: string,
  channelId: string,
) => Promise<{ threadId: string } | null>;

export function createResponsibilityStore(
  database: Database,
  options: {
    resolveTarget: ResponsibilityTargetResolver;
    /**
     * Escouade (#663) : la personne est-elle écartée, lu en base au début de chaque run d'un
     * objectif (`people/ecart.ts`). Exigé, pour que le câblage ne puisse pas l'oublier.
     */
    ecart: EcartDeLaPersonne;
  },
): ResponsibilityStore {
  /*
   * Escouade (#663) : la vérification d'un run, qui ne lève jamais. Une panne de la base n'est pas
   * une réponse : elle n'est lue ni « écartée » ni « pas écartée », mais `illisible`, et le run est
   * sauté sans tour, comme le passage d'une tâche programmée (`routines/runner.ts`).
   */
  async function ecartDuProprietaire(
    ownerUserId: string,
    runId: string,
  ): Promise<Ecart | "illisible" | null> {
    try {
      return await options.ecart(ownerUserId);
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "goal-owner-unchecked",
          runId,
          reason: reasonWithoutStatement(error),
        }),
      );
      return "illisible";
    }
  }
  async function owned(
    connection: Connection,
    ownerUserId: string,
    id: string,
    lock = false,
  ): Promise<Responsibility> {
    const query = connection
      .select()
      .from(responsibilities)
      .where(
        and(
          eq(responsibilities.id, id),
          eq(responsibilities.ownerUserId, ownerUserId),
        ),
      );
    const [row] = await (lock ? query.for("update") : query);
    if (!row) throw new ResponsibilityNotFoundError();
    return row;
  }
  async function queueRun(
    transaction: Transaction,
    runId: string,
    key = runId,
  ) {
    await transaction
      .insert(workItems)
      .values({ kind: RESPONSIBILITY_RUN_KIND, key, payload: { runId } })
      .onConflictDoNothing();
  }
  /**
   * Why this goal runs again and again (`GoalRepeats`), read where it already lives: its own flag,
   * its subscriptions, its enabled triggers, and the enabled routines of its Bot that run it
   * (`routineRunsGoal`: the goal a routine records, or for an older routine its id or whole quoted
   * title).
   */
  async function repeatsOf(
    connection: Connection,
    goal: Pick<
      Responsibility,
      "id" | "ownerUserId" | "agentId" | "title" | "recurring" | "subscriptions"
    >,
  ): Promise<GoalRepeats | null> {
    if (goal.recurring) return "recurring";
    // A person keeps at most 20 routines switched on (`MAX_ENABLED_ROUTINES`), so this read is small.
    const enabled = await connection
      .select({
        goalId: routines.goalId,
        goalByTitle: routines.goalByTitle,
        instruction: routines.instruction,
      })
      .from(routines)
      .where(
        and(
          eq(routines.ownerUserId, goal.ownerUserId),
          eq(routines.agentId, goal.agentId),
          eq(routines.enabled, true),
        ),
      );
    if (enabled.some((routine) => routineRunsGoal(routine, goal)))
      return "routine";
    if (goal.subscriptions.length > 0) return "event";
    const [trigger] = await connection
      .select({ id: responsibilityTriggers.id })
      .from(responsibilityTriggers)
      .where(
        and(
          eq(responsibilityTriggers.responsibilityId, goal.id),
          eq(responsibilityTriggers.enabled, true),
        ),
      )
      .limit(1);
    return trigger ? "event" : null;
  }
  /**
   * Escouade (#1861) : les exécutions de cet objectif qui ont commencé et ne sont pas finies. Chacune
   * attend une réponse, tourne, ou repart avec la réponse reçue. Celle qui n'a pas commencé ne compte pas.
   */
  async function executionsOuvertes(
    connection: Connection,
    id: string,
  ): Promise<{ attendent: string[]; tourne: boolean; aucune: boolean }> {
    const rows = await connection
      .select({ id: responsibilityRuns.id, status: responsibilityRuns.status })
      .from(responsibilityRuns)
      .where(
        and(
          eq(responsibilityRuns.responsibilityId, id),
          or(
            inArray(responsibilityRuns.status, ["waiting", "running"]),
            and(
              eq(responsibilityRuns.status, "queued"),
              isNotNull(responsibilityRuns.continuation),
            ),
          ),
        ),
      );
    const attendent = rows
      .filter(({ status }) => status === "waiting")
      .map((row) => row.id);
    return {
      attendent,
      tourne: rows.length > attendent.length,
      aucune: rows.length === 0,
    };
  }
  /** Escouade (#1861) : cet objectif a été arrêté parce qu'il visait un groupe, pas par la personne. */
  const ARRETE_POUR_LE_GROUPE = sql<boolean>`exists (select 1 from ${responsibilityRuns} where ${responsibilityRuns.responsibilityId} = ${responsibilities.id} and ${responsibilityRuns.error} = ${AVIS_DU_GROUPE.goal})`;
  const store: ResponsibilityStore = {
    async create(ownerUserId, input) {
      const value = parseResponsibilityInput(input);
      const target = await options.resolveTarget(
        ownerUserId,
        value.agentId,
        value.channelId,
      );
      if (!target)
        throw new ResponsibilityRefusedError(
          "Choose an accessible Bot and conversation you belong to.",
        );
      if (await estUnGroupe(database, ownerUserId, value.channelId))
        throw new ResponsibilityGroupError();
      const [row] = await database
        .insert(responsibilities)
        .values({
          id: randomUUID(),
          ownerUserId,
          threadId: target.threadId,
          ...value,
        })
        .returning();
      if (!row) throw new Error("Responsibility creation returned no row.");
      return row;
    },
    async list(ownerUserId) {
      const rows = await database
        .select({
          goal: responsibilities,
          groupe: EST_PARTAGEE,
          arrete: ARRETE_POUR_LE_GROUPE,
        })
        .from(responsibilities)
        // Escouade (#1861) : seulement une conversation dont la personne est encore membre.
        .leftJoin(
          channels,
          and(
            eq(channels.id, responsibilities.channelId),
            isNull(channels.deletedAt),
            sql`exists (select 1 from ${channelMemberships} where ${channelMemberships.channelId} = ${channels.id} and ${channelMemberships.userId} = ${ownerUserId})`,
          ),
        )
        .where(eq(responsibilities.ownerUserId, ownerUserId))
        .orderBy(desc(responsibilities.updatedAt))
        .limit(100);
      return rows.map(({ goal, groupe, arrete }) => ({
        ...goal,
        groupConversation: groupe,
        needsConversation:
          groupe &&
          (goal.status === "active" || (goal.status === "paused" && arrete)),
      }));
    },
    get: (ownerUserId, id) => owned(database, ownerUserId, id),
    async update(ownerUserId, id, input) {
      const patch = parseResponsibilityPatch(input);
      return database.transaction(async (transaction) => {
        await owned(transaction, ownerUserId, id, true);
        const [row] = await transaction
          .update(responsibilities)
          .set({ ...patch, updatedAt: new Date() })
          .where(eq(responsibilities.id, id))
          .returning();
        if (!row) throw new ResponsibilityNotFoundError();
        return row;
      });
    },
    async setConversation(ownerUserId, id, channelId, evenIfWaiting = false) {
      const goal = await owned(database, ownerUserId, id);
      // Lu avant la transaction, comme dans `beginRun` : il prend ses propres connexions.
      const target = await options.resolveTarget(
        ownerUserId,
        goal.agentId,
        channelId,
      );
      if (!target)
        throw new ResponsibilityRefusedError(
          "Choose an accessible Bot and conversation you belong to.",
        );
      return database.transaction(async (transaction) => {
        const existing = await owned(transaction, ownerUserId, id, true);
        if (existing.status === "completed")
          throw new ResponsibilityRefusedError(
            "A completed goal can't be resumed. Create a new goal.",
          );
        if (await estUnGroupe(transaction, ownerUserId, channelId))
          throw new ResponsibilityGroupError();
        if (channelId !== existing.channelId) {
          const { attendent, tourne } = await executionsOuvertes(
            transaction,
            id,
          );
          if (tourne) throw new ResponsibilityRunOpenError();
          if (attendent.length && !evenIfWaiting)
            throw new ResponsibilityWaitingError();
          // Reprise plus tard, elle répondrait dans un fil où rien n'a été demandé.
          if (attendent.length)
            await transaction
              .update(responsibilityRuns)
              .set({
                status: "skipped",
                error: ABANDONNEE,
                finishedAt: new Date(),
              })
              .where(inArray(responsibilityRuns.id, attendent));
        }
        const [row] = await transaction
          .update(responsibilities)
          .set({
            channelId,
            threadId: target.threadId,
            status: "active",
            updatedAt: new Date(),
          })
          .where(eq(responsibilities.id, id))
          .returning();
        if (!row) throw new ResponsibilityNotFoundError();
        return row;
      });
    },
    async transition(ownerUserId, id, status) {
      if (!["active", "paused", "completed"].includes(status))
        throw new ResponsibilityRefusedError(
          "Choose active, paused or completed.",
        );
      return database.transaction(async (transaction) => {
        const existing = await owned(transaction, ownerUserId, id, true);
        if (existing.status === "completed" && status !== "completed")
          throw new ResponsibilityRefusedError(
            "A completed goal can't be resumed. Create a new goal.",
          );
        /*
         * Escouade (#1861) : il ne repart pas vers un groupe. Une exécution qui n'est pas finie, elle,
         * finit dans son fil, et ne se reprend que si l'objectif est actif : il repart alors pour elle,
         * et `beginRun` saute les suivantes.
         */
        if (
          status === "active" &&
          (await estUnGroupe(transaction, ownerUserId, existing.channelId)) &&
          (await executionsOuvertes(transaction, id)).aucune
        )
          throw new ResponsibilityGroupError(OBJECTIF_DE_GROUPE);
        const [row] = await transaction
          .update(responsibilities)
          .set({
            status,
            completedAt:
              status === "completed"
                ? (existing.completedAt ?? new Date())
                : null,
            updatedAt: new Date(),
          })
          .where(eq(responsibilities.id, id))
          .returning();
        if (!row) throw new ResponsibilityNotFoundError();
        return row;
      });
    },
    async recordProgress(ownerUserId, id, input, agentId) {
      const summary = input.summary.trim();
      if (!summary || summary.length > 6000)
        throw new ResponsibilityRefusedError(
          "Progress must contain 1–6000 characters.",
        );
      return database.transaction(async (transaction) => {
        const existing = await owned(transaction, ownerUserId, id, true);
        if (agentId && existing.agentId !== agentId)
          throw new ResponsibilityNotFoundError();
        if (existing.status !== "active")
          throw new ResponsibilityRefusedError(
            "Only an active goal can make progress.",
          );
        if (input.sourceRunId) {
          const [run] = await transaction
            .select()
            .from(responsibilityRuns)
            .where(
              and(
                eq(responsibilityRuns.id, input.sourceRunId),
                eq(responsibilityRuns.responsibilityId, id),
                eq(responsibilityRuns.status, "running"),
              ),
            );
          if (!run)
            throw new ResponsibilityRefusedError(
              "Progress must come from the goal's current run.",
            );
          // A run of a goal that repeats is one of many: it records its result, and the person ends it.
          const repeats = input.complete
            ? await repeatsOf(transaction, existing)
            : null;
          if (repeats)
            throw new ResponsibilityRefusedError(
              `This goal repeats because ${whyItRepeats(repeats)}, so a run can't complete it. Record this run's progress without complete, and the goal stays active. Only the person ends it.`,
            );
        }
        const [row] = await transaction
          .update(responsibilities)
          .set({
            progress: summary,
            ...(input.complete
              ? { status: "completed" as const, completedAt: new Date() }
              : {}),
            updatedAt: new Date(),
          })
          .where(eq(responsibilities.id, id))
          .returning();
        if (!row) throw new ResponsibilityNotFoundError();
        return row;
      });
    },
    repeats: async (ownerUserId, id) =>
      repeatsOf(database, await owned(database, ownerUserId, id)),
    async listRuns(ownerUserId, id) {
      await owned(database, ownerUserId, id);
      return database
        .select()
        .from(responsibilityRuns)
        .where(eq(responsibilityRuns.responsibilityId, id))
        .orderBy(desc(responsibilityRuns.createdAt))
        .limit(50);
    },
    async ingestEvent(input, inscrire) {
      const event = parseResponsibilityEvent(input);
      return database.transaction(async (transaction) => {
        if (event.responsibilityId)
          await owned(transaction, event.ownerUserId, event.responsibilityId);
        if (event.triggerId) {
          // The ingress resolved this trigger server-side; re-checked here so a caller of the store
          // cannot name a trigger that is not this owner's registration for this responsibility.
          const [trigger] = await transaction
            .select({ id: responsibilityTriggers.id })
            .from(responsibilityTriggers)
            .where(
              and(
                eq(responsibilityTriggers.id, event.triggerId),
                eq(responsibilityTriggers.ownerUserId, event.ownerUserId),
                eq(
                  responsibilityTriggers.responsibilityId,
                  event.responsibilityId ?? "",
                ),
              ),
            );
          if (!trigger) throw new ResponsibilityNotFoundError();
        }
        const eventId = randomUUID();
        const inserted = await transaction
          .insert(responsibilityEvents)
          .values({
            id: eventId,
            ownerUserId: event.ownerUserId,
            source: event.source,
            externalId: event.externalId,
            type: event.type,
            payload: event.payload,
          })
          .onConflictDoNothing({
            target: [
              responsibilityEvents.ownerUserId,
              responsibilityEvents.source,
              responsibilityEvents.externalId,
            ],
          })
          .returning({ id: responsibilityEvents.id });
        if (inserted.length === 0) {
          const [existing] = await transaction
            .select({ id: responsibilityEvents.id })
            .from(responsibilityEvents)
            .where(
              and(
                eq(responsibilityEvents.ownerUserId, event.ownerUserId),
                eq(responsibilityEvents.source, event.source),
                eq(responsibilityEvents.externalId, event.externalId),
              ),
            );
          if (!existing)
            throw new Error(
              "Duplicate responsibility event could not be loaded.",
            );
          const runs = await transaction
            .select({ id: responsibilityRuns.id })
            .from(responsibilityRuns)
            .where(eq(responsibilityRuns.eventId, existing.id));
          return {
            eventId: existing.id,
            duplicate: true,
            runIds: runs.map((run) => run.id),
          };
        }
        const candidates = await transaction
          .select()
          .from(responsibilities)
          .where(
            and(
              eq(responsibilities.ownerUserId, event.ownerUserId),
              inArray(responsibilities.status, ["active", "paused"]),
              ...(event.responsibilityId
                ? [eq(responsibilities.id, event.responsibilityId)]
                : []),
            ),
          )
          .for("update");
        const matching = candidates.filter(
          (goal) =>
            (event.source === "manual" && event.responsibilityId === goal.id) ||
            (event.triggerId !== undefined &&
              event.responsibilityId === goal.id) ||
            goal.subscriptions.some(
              (subscription) =>
                subscription.source === event.source &&
                (subscription.eventType === event.type ||
                  subscription.eventType === "*"),
            ),
        );
        const runIds: string[] = [];
        for (const goal of matching) {
          const runId = randomUUID();
          /*
           * Escouade (#1861) : arrêté parce qu'il visait un groupe, il dit ce qu'il a manqué. Lu une fois
           * son verrou pris : avec lui, l'avis que l'arrêt écrivait à cet instant n'était pas encore là.
           */
          if (goal.status === "paused") {
            const [arrete] = await transaction
              .select({ id: responsibilities.id })
              .from(responsibilities)
              .where(
                and(eq(responsibilities.id, goal.id), ARRETE_POUR_LE_GROUPE),
              );
            if (
              arrete &&
              (await estUnGroupe(transaction, goal.ownerUserId, goal.channelId))
            )
              await transaction.insert(responsibilityRuns).values({
                id: runId,
                responsibilityId: goal.id,
                eventId,
                status: "skipped",
                error: AVIS_DU_GROUPE.goal,
                finishedAt: new Date(),
              });
            continue;
          }
          await transaction
            .insert(responsibilityRuns)
            .values({ id: runId, responsibilityId: goal.id, eventId });
          await queueRun(transaction, runId);
          runIds.push(runId);
        }
        const result = { eventId, duplicate: false, runIds };
        await inscrire?.(transaction, result);
        return result;
      });
    },
    async beginRun(runId, recovery) {
      // Resolve access before taking pooled transaction connections. The resolver reads the
      // actor/Bot/channel stores; running it inside two simultaneous transactions on a pool of
      // two would deadlock both while each waited for a third connection.
      const [reference] = await database
        .select({ responsibilityId: responsibilityRuns.responsibilityId })
        .from(responsibilityRuns)
        .where(eq(responsibilityRuns.id, runId));
      if (!reference) return null;
      const [targetGoal] = await database
        .select()
        .from(responsibilities)
        .where(eq(responsibilities.id, reference.responsibilityId));
      if (!targetGoal) return null;
      /*
       * Escouade (#663) : UNE PERSONNE ÉCARTÉE N'A PLUS DE RUN D'OBJECTIF. Son accès retiré par un
       * administrateur ou par l'annuaire, ou plus aucun rôle : le run est sauté, avec sa raison,
       * sans tour. Lu ici, avant `resolveTarget`, qui lit le rôle par `actorFor` et lève sans rôle :
       * plus bas, la vérification ne verrait jamais une personne sans rôle. Cela vaut pour tout ce
       * qui lance un run : Exécuter maintenant, une tâche programmée qui le porte, un déclencheur
       * (webhook, Slack, GitHub, courriel), et la reprise d'un run qui attendait.
       */
      const ecartee =
        targetGoal.status === "active"
          ? await ecartDuProprietaire(targetGoal.ownerUserId, runId)
          : null;
      const target =
        targetGoal.status === "active" && !ecartee
          ? await options.resolveTarget(
              targetGoal.ownerUserId,
              targetGoal.agentId,
              targetGoal.channelId,
            )
          : null;
      const repeats =
        targetGoal.status === "active" && !ecartee
          ? await repeatsOf(database, targetGoal)
          : null;
      return database.transaction(async (transaction) => {
        const [reference] = await transaction
          .select({ responsibilityId: responsibilityRuns.responsibilityId })
          .from(responsibilityRuns)
          .where(eq(responsibilityRuns.id, runId));
        if (!reference) return null;
        const [goal] = await transaction
          .select()
          .from(responsibilities)
          .where(eq(responsibilities.id, reference.responsibilityId))
          .for("update");
        if (!goal) return null;
        const [run] = await transaction
          .select()
          .from(responsibilityRuns)
          .where(eq(responsibilityRuns.id, runId))
          .for("update");
        if (!run) return null;
        if (run.status === "running" && recovery?.recovered) {
          await transaction
            .update(responsibilityRuns)
            .set({
              status: "failed",
              error:
                "The worker stopped during this run. Actions may already have executed; this run was not replayed.",
              finishedAt: new Date(),
            })
            .where(eq(responsibilityRuns.id, runId));
          return null;
        }
        if (run.status !== "queued") return null;
        /*
         * Escouade (#1861) : il vise un groupe, qui n'affiche pas sa réponse. Aucun tour ne part, et il
         * est mis en pause jusqu'à ce que la personne choisisse où il publie. Une exécution reprise après
         * une réponse finit dans son fil ; tant qu'une autre n'est pas finie, il reste actif, sans quoi
         * elle ne se reprendrait plus.
         */
        if (
          goal.status === "active" &&
          !ecartee &&
          !run.continuation &&
          (await estUnGroupe(transaction, goal.ownerUserId, goal.channelId))
        ) {
          await transaction
            .update(responsibilityRuns)
            .set({
              status: "skipped",
              error: AVIS_DU_GROUPE.goal,
              finishedAt: new Date(),
            })
            .where(eq(responsibilityRuns.id, runId));
          if ((await executionsOuvertes(transaction, goal.id)).aucune)
            await transaction
              .update(responsibilities)
              .set({ status: "paused", updatedAt: new Date() })
              .where(eq(responsibilities.id, goal.id));
          return null;
        }
        if (
          goal.status !== "active" ||
          ecartee ||
          !target ||
          target.threadId !== goal.threadId
        ) {
          await transaction
            .update(responsibilityRuns)
            .set({
              status: "skipped",
              error:
                goal.status !== "active"
                  ? `The goal is ${goal.status}.`
                  : ecartee === "illisible"
                    ? passageIllisible("goal")
                    : ecartee
                      ? passageSauteParce(ecartee, "goal")
                      : "Bot or conversation access changed.",
              finishedAt: new Date(),
            })
            .where(eq(responsibilityRuns.id, runId));
          return null;
        }
        const [event] = await transaction
          .select()
          .from(responsibilityEvents)
          .where(eq(responsibilityEvents.id, run.eventId));
        if (!event) throw new Error("Responsibility run has no event.");
        await transaction
          .update(responsibilityRuns)
          .set({ status: "running", startedAt: new Date(), finishedAt: null })
          .where(eq(responsibilityRuns.id, runId));
        return {
          runId,
          responsibilityId: goal.id,
          ownerUserId: goal.ownerUserId,
          agentId: goal.agentId,
          channelId: goal.channelId,
          threadId: goal.threadId,
          instruction: goal.instruction,
          successCriteria: goal.successCriteria,
          progress: goal.progress,
          eventId: run.eventId,
          event: {
            source: event.source,
            type: event.type,
            payload: event.payload,
          },
          continuation: run.continuation,
          repeats,
        };
      });
    },
    async settleRun(runId, outcome) {
      await database.transaction(async (transaction) => {
        const [reference] = await transaction
          .select({ responsibilityId: responsibilityRuns.responsibilityId })
          .from(responsibilityRuns)
          .where(eq(responsibilityRuns.id, runId));
        if (!reference) throw new ResponsibilityNotFoundError();
        await transaction
          .select({ id: responsibilities.id })
          .from(responsibilities)
          .where(eq(responsibilities.id, reference.responsibilityId))
          .for("update");
        const [run] = await transaction
          .select()
          .from(responsibilityRuns)
          .where(eq(responsibilityRuns.id, runId))
          .for("update");
        if (run?.status !== "running")
          throw new ResponsibilityRefusedError(
            "This goal's run is no longer running.",
          );
        const replyText =
          outcome.status === "succeeded"
            ? outcome.replyText.slice(0, 32_000)
            : null;
        await transaction
          .update(responsibilityRuns)
          .set({
            status: outcome.status,
            replyText,
            error: "error" in outcome ? outcome.error : null,
            waiting: outcome.status === "waiting" ? outcome.waiting : null,
            continuation: null,
            finishedAt: outcome.status === "waiting" ? null : new Date(),
          })
          .where(eq(responsibilityRuns.id, runId));
        if (outcome.status === "succeeded")
          await transaction
            .update(responsibilities)
            .set({ lastResult: replyText, updatedAt: new Date() })
            .where(eq(responsibilities.id, run.responsibilityId));
      });
    },
    async requeueRun(runId) {
      const [requeued] = await database
        .update(responsibilityRuns)
        .set({ status: "queued", startedAt: null, finishedAt: null })
        .where(
          and(
            eq(responsibilityRuns.id, runId),
            eq(responsibilityRuns.status, "running"),
          ),
        )
        .returning({ id: responsibilityRuns.id });
      return Boolean(requeued);
    },
    async resumeWaiting(ownerUserId, runId, response) {
      if (JSON.stringify(response)?.length > 32_768)
        throw new ResponsibilityRefusedError(
          "Continuation response exceeds 32 KiB.",
        );
      return database.transaction(async (transaction) => {
        const [reference] = await transaction
          .select({ responsibilityId: responsibilityRuns.responsibilityId })
          .from(responsibilityRuns)
          .where(eq(responsibilityRuns.id, runId));
        if (!reference) throw new ResponsibilityNotFoundError();
        const goal = await owned(
          transaction,
          ownerUserId,
          reference.responsibilityId,
          true,
        );
        const [run] = await transaction
          .select()
          .from(responsibilityRuns)
          .where(eq(responsibilityRuns.id, runId))
          .for("update");
        if (!run) throw new ResponsibilityNotFoundError();
        if (goal.status !== "active")
          throw new ResponsibilityRefusedError(
            "Resume the goal before answering its waiting run.",
          );
        if (run.status !== "waiting" || !run.waiting) return false;
        await transaction
          .update(responsibilityRuns)
          .set({
            status: "queued",
            continuation: { waiting: run.waiting, response },
            error: null,
          })
          .where(eq(responsibilityRuns.id, runId));
        await queueRun(transaction, runId, `${runId}:resume:${randomUUID()}`);
        return true;
      });
    },
  };
  return store;
}
