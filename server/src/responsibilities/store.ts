import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNotNull, ne, or, sql } from "drizzle-orm";
import {
  estPartagee,
  FINIE_DANS_LE_GROUPE,
  type OuvrirHorsDuGroupe,
  PAS_DE_CONVERSATION,
  RESTE_DANS_LE_GROUPE,
} from "../channels/hors-du-groupe";
import { reasonWithoutStatement } from "../db/query-failure";
import type { Database } from "../db/client";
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
  type ResponsibilityStore,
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

type Ouverture = Awaited<ReturnType<OuvrirHorsDuGroupe>>;

export function createResponsibilityStore(
  database: Database,
  options: {
    resolveTarget: ResponsibilityTargetResolver;
    /**
     * Escouade (#663) : la personne est-elle écartée, lu en base au début de chaque run d'un
     * objectif (`people/ecart.ts`). Exigé, pour que le câblage ne puisse pas l'oublier.
     */
    ecart: EcartDeLaPersonne;
    /** Escouade (#1861) : ouvre la conversation d'un objectif qui quitte un groupe. */
    ouvrir?: OuvrirHorsDuGroupe;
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
  /** La conversation d'un objectif n'a pas pu s'ouvrir : la cause au journal, et le run est sauté. */
  function sansConversation(runId: string, error: unknown): null {
    console.error(
      JSON.stringify({
        type: "goal-conversation-unavailable",
        runId,
        reason: reasonWithoutStatement(error),
      }),
    );
    return null;
  }
  async function autreRunOuvert(
    connection: Connection,
    goalId: string,
    runId: string,
  ): Promise<boolean> {
    const [autre] = await connection
      .select({ id: responsibilityRuns.id })
      .from(responsibilityRuns)
      .where(
        and(
          eq(responsibilityRuns.responsibilityId, goalId),
          ne(responsibilityRuns.id, runId),
          or(
            inArray(responsibilityRuns.status, ["running", "waiting"]),
            // Répondu, et pas encore repris. Clos, un run peut garder sa continuation : il ne compte plus.
            and(
              eq(responsibilityRuns.status, "queued"),
              isNotNull(responsibilityRuns.continuation),
            ),
          ),
        ),
      )
      .limit(1);
    return Boolean(autre);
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
      if (await estPartagee(database, value.channelId))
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
    list: (ownerUserId) =>
      database
        .select()
        .from(responsibilities)
        .where(eq(responsibilities.ownerUserId, ownerUserId))
        .orderBy(desc(responsibilities.updatedAt))
        .limit(100),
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
              eq(responsibilities.status, "active"),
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
        .select({
          responsibilityId: responsibilityRuns.responsibilityId,
          reprise: sql<boolean>`${responsibilityRuns.continuation} is not null`,
        })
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
      /*
       * Escouade (#1861) : JAMAIS DANS UN GROUPE (`channels/hors-du-groupe.ts`). La reprise d'un run
       * déjà commencé reste dans son fil : l'instantané qu'elle porte est celui de ce fil.
       */
      const dansUnGroupe =
        Boolean(target) && (await estPartagee(database, targetGoal.channelId));
      const viseUnGroupe = dansUnGroupe && !reference.reprise;
      let ouvrir: Ouverture | null = null;
      if (viseUnGroupe)
        try {
          if (!options.ouvrir) throw new ResponsibilityGroupError();
          ouvrir = await options.ouvrir(
            targetGoal.ownerUserId,
            targetGoal.agentId,
          );
        } catch (error) {
          ouvrir = sansConversation(runId, error);
        }
      const commence = await database.transaction(async (transaction) => {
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
        // Un autre run vient de le déplacer : tout ce qui a été lu plus haut est à relire.
        if (goal.channelId !== targetGoal.channelId) return "deplace";
        /*
         * Un autre run de cet objectif qui attend une réponse, ou qui tourne, reprendrait dans le fil
         * de l'objectif : celui-ci n'est pas déplacé tant qu'il y en a un, et l'historique le dit.
         */
        const reste =
          viseUnGroupe && (await autreRunOuvert(transaction, goal.id, runId));
        const peutTourner =
          goal.status === "active" &&
          !ecartee &&
          target?.threadId === goal.threadId;
        const aOuvrir = peutTourner && viseUnGroupe && !reste;
        // Dans son propre point de reprise : un refus ici ne défait que l'ouverture, et le run est sauté.
        const neuve =
          aOuvrir && ouvrir
            ? await transaction
                .transaction((essai) =>
                  ouvrir(essai, {
                    nom: goal.title,
                    deplace: { quoi: "goal", id: goal.id },
                  }),
                )
                .catch((error) => sansConversation(runId, error))
            : null;
        if (!peutTourner || (aOuvrir && !neuve)) {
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
                      : aOuvrir
                        ? PAS_DE_CONVERSATION.goal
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
        if (neuve)
          await transaction
            .update(responsibilities)
            .set({
              channelId: neuve.id,
              threadId: neuve.threadId,
              updatedAt: new Date(),
            })
            .where(eq(responsibilities.id, goal.id));
        await transaction
          .update(responsibilityRuns)
          .set({
            status: "running",
            startedAt: new Date(),
            finishedAt: null,
            error: reste
              ? RESTE_DANS_LE_GROUPE.goal
              : dansUnGroupe && !neuve
                ? FINIE_DANS_LE_GROUPE
                : null,
          })
          .where(eq(responsibilityRuns.id, runId));
        return {
          runId,
          responsibilityId: goal.id,
          ownerUserId: goal.ownerUserId,
          agentId: goal.agentId,
          channelId: neuve?.id ?? goal.channelId,
          threadId: neuve?.threadId ?? goal.threadId,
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
      return commence === "deplace"
        ? await store.beginRun(runId, recovery)
        : commence;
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
            // Escouade (#1861) : réussi, il garde ce que `beginRun` a dit de sa conversation.
            error: "error" in outcome ? outcome.error : run.error,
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
