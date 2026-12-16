/**
 * Resetting a Bot for one person: their conversations with it, what it remembers for them, and the
 * work it has scheduled for them, gone; the Bot itself, and everybody else's use of it, untouched.
 *
 * PLANNED, THEN DONE. `plan` counts what would go, per kind, and a person is shown that notice before
 * anything is deleted; `execute` refuses unless the caller confirms, and deletes only what `plan`
 * would have counted at that moment.
 *
 * A CONVERSATION IS THE PERSON'S ONLY WHEN IT IS THEIRS ALONE: this Bot the only Bot in it and this
 * person the only member. A group conversation, or one somebody else is in, is someone else's too,
 * so it is kept and counted as kept, and the notice says so.
 *
 * Conversations go the way every other deletion of them does, soft, through the channel store, so
 * every open tab is told and the thread survives on the platform as it would for a manual delete.
 * Escouade (#909, septième lot) : on the reset's own transaction, with everything else it deletes
 * and its trail row, so `bot.reset` counts only what went with it; the purge of their sub-agent
 * threads follows the commit.
 * Routines, responsibilities and memory sources are deleted, and their runs and imported memories
 * with them through the foreign keys that already cascade.
 *
 * "STARTS FRESH" ALSO MEANS what the Bot learned and was allowed on its own: memories it formed for
 * this person, the background research it runs for them (its suggestions go with it, and any run
 * already queued is cancelled), and the standing permissions they gave it ("Always allow" and
 * "pre-approved" rules, which include always sharing private information). Rules that make the Bot
 * ask first or hand work back protect the person, so a reset keeps those.
 *
 * For the same reason a reset keeps the person's "no" to a default: a memory source or background
 * research they had turned off is recorded as turned down (`memory/defaults.ts`), so starting fresh
 * never switches back on what they switched off. What they left on comes back on by default.
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { AuditTransaction } from "../audit";
import type { Database } from "../db/client";
import { reasonWithoutStatement } from "../db/query-failure";
import {
  approvalRules,
  channelAgents,
  channelMemberships,
  channels,
  memorySources,
  personalMemories,
  proactiveSettings,
  proactiveSuggestions,
  responsibilities,
  routines,
  workItems,
} from "../db/schema";
import { lockDefaults, recordOptOut, sourceServerId } from "../memory/defaults";
import { PROACTIVE_RUN_KIND } from "../proactive/engine";
import type { Inscription } from "../trace-obligatoire";
import type { AgentActor } from "./profile-types";
import { WAKE_UP_KIND } from "./wake-up";

export type ResetPlan = {
  conversations: number;
  /** Conversations with this Bot that are shared with others, and so are kept. */
  sharedConversationsKept: number;
  memorySources: number;
  memories: number;
  routines: number;
  responsibilities: number;
  followUps: number;
  /** Memories the Bot formed itself from what it read for this person. */
  formedMemories: number;
  /** This person's background research by the Bot, with its suggestions. */
  backgroundResearch: number;
  /** "Always allow" and pre-approved rules this person gave the Bot. */
  standingApprovals: number;
};

export type BotReset = ReturnType<typeof createBotReset>;

export function createBotReset(options: {
  database: Database;
  /**
   * Escouade (#909, septième lot) : la suppression douce d'une conversation, sur la transaction de
   * la réinitialisation (`supprimerUneConversation`, `channels/routes.ts`). Rend `true` quand elle
   * l'a supprimée.
   */
  softDeleteChannel: (
    transaction: AuditTransaction,
    actor: AgentActor,
    channelId: string,
  ) => Promise<boolean>;
  /**
   * Ce qu'une conversation supprimée demande une fois la transaction validée : la purge des fils de
   * ses sous-agents (`purgeConversationSubthreads`). Un échec ne défait rien, déjà validé.
   */
  afterDeleted?: (channelId: string) => Promise<void>;
}) {
  const { database, softDeleteChannel, afterDeleted } = options;

  /** Every live conversation this person is in that has this Bot in it, split by whether it is theirs alone. */
  async function conversations(
    ownerUserId: string,
    agentId: string,
    executor: Pick<Database, "select"> = database,
  ) {
    const rows = await executor
      .select({
        id: channels.id,
        packageId: channels.packageId,
        otherBots: sql<number>`(select count(*) from ${channelAgents} other_bots where other_bots.channel_id = ${channels.id} and other_bots.agent_id <> ${agentId})::int`,
        otherMembers: sql<number>`(select count(*) from ${channelMemberships} other_members where other_members.channel_id = ${channels.id} and other_members.user_id <> ${ownerUserId})::int`,
      })
      .from(channels)
      .innerJoin(
        channelMemberships,
        and(
          eq(channelMemberships.channelId, channels.id),
          eq(channelMemberships.userId, ownerUserId),
        ),
      )
      .innerJoin(
        channelAgents,
        and(
          eq(channelAgents.channelId, channels.id),
          eq(channelAgents.agentId, agentId),
        ),
      )
      .where(isNull(channels.deletedAt));
    const alone = rows.filter(
      (row) =>
        row.packageId === null && row.otherBots === 0 && row.otherMembers === 0,
    );
    return {
      mine: alone.map((row) => row.id),
      kept: rows.length - alone.length,
    };
  }

  const pendingFollowUps = (ownerUserId: string, agentId: string) =>
    and(
      eq(workItems.kind, WAKE_UP_KIND),
      isNull(workItems.finishedAt),
      sql`${workItems.payload}->>'ownerUserId' = ${ownerUserId}`,
      sql`${workItems.payload}->>'agentId' = ${agentId}`,
    );

  const formedMemories = (ownerUserId: string, agentId: string) =>
    and(
      eq(personalMemories.ownerUserId, ownerUserId),
      eq(personalMemories.formedByAgentId, agentId),
      isNull(personalMemories.sourceId),
      isNull(personalMemories.deletedAt),
    );

  const research = (ownerUserId: string, agentId: string) =>
    and(
      eq(proactiveSettings.ownerUserId, ownerUserId),
      eq(proactiveSettings.agentId, agentId),
    );

  /** Grants only: a rule that makes the Bot ask first or hand back is the person's protection. */
  const standingApprovals = (ownerUserId: string, agentId: string) =>
    and(
      eq(approvalRules.ownerUserId, ownerUserId),
      eq(approvalRules.botId, agentId),
      inArray(approvalRules.behaviour, ["allow", "pre_approved"]),
      isNull(approvalRules.revokedAt),
    );

  async function count(query: Promise<{ total: number }[]>): Promise<number> {
    const [row] = await query;
    return row?.total ?? 0;
  }

  async function plan(
    ownerUserId: string,
    agentId: string,
  ): Promise<ResetPlan> {
    const conversationsFound = await conversations(ownerUserId, agentId);
    const sources = await database
      .select({ id: memorySources.id })
      .from(memorySources)
      .where(
        and(
          eq(memorySources.ownerUserId, ownerUserId),
          eq(memorySources.agentId, agentId),
        ),
      );
    const total = sql<number>`count(*)::int`;
    return {
      conversations: conversationsFound.mine.length,
      sharedConversationsKept: conversationsFound.kept,
      memorySources: sources.length,
      memories:
        sources.length === 0
          ? 0
          : await count(
              database
                .select({ total })
                .from(personalMemories)
                .where(
                  and(
                    eq(personalMemories.ownerUserId, ownerUserId),
                    inArray(
                      personalMemories.sourceId,
                      sources.map((source) => source.id),
                    ),
                    isNull(personalMemories.deletedAt),
                  ),
                ),
            ),
      routines: await count(
        database
          .select({ total })
          .from(routines)
          .where(
            and(
              eq(routines.ownerUserId, ownerUserId),
              eq(routines.agentId, agentId),
            ),
          ),
      ),
      responsibilities: await count(
        database
          .select({ total })
          .from(responsibilities)
          .where(
            and(
              eq(responsibilities.ownerUserId, ownerUserId),
              eq(responsibilities.agentId, agentId),
            ),
          ),
      ),
      followUps: await count(
        database
          .select({ total })
          .from(workItems)
          .where(pendingFollowUps(ownerUserId, agentId)),
      ),
      formedMemories: await count(
        database
          .select({ total })
          .from(personalMemories)
          .where(formedMemories(ownerUserId, agentId)),
      ),
      backgroundResearch: await count(
        database
          .select({ total })
          .from(proactiveSettings)
          .where(research(ownerUserId, agentId)),
      ),
      standingApprovals: await count(
        database
          .select({ total })
          .from(approvalRules)
          .where(standingApprovals(ownerUserId, agentId)),
      ),
    };
  }

  return {
    plan,

    /**
     * Delete what `plan` counts, for this person only. Returns what was actually deleted.
     *
     * Escouade (#549) : la trace (`bot.reset`) s'écrit dans la transaction des effacements ; un refus
     * du registre les défait tous. Escouade (#909, septième lot) : les conversations de la personne
     * seule aussi, supprimées sur cette transaction, si bien que la ligne compte ce qui est fait.
     * Seule la purge de leurs sous-fils suit la validation, comme pour toute suppression d'une
     * conversation : une purge qui échoue est signalée au journal, sans rien défaire.
     */
    async execute(
      actor: AgentActor,
      agentId: string,
      inscrire?: Inscription<ResetPlan>,
    ): Promise<ResetPlan> {
      const ownerUserId = actor.id;
      const removed: string[] = [];

      const deleted = await database.transaction(async (transaction) => {
        // The lock defaults adoption takes, so no default is adopted between these reads and the deletes.
        await lockDefaults(transaction, ownerUserId, agentId);
        /*
         * Escouade (#909, septième lot) : les conversations de la personne seule, lues et
         * supprimées sur cette transaction, avant la trace. Avant, elles l'étaient après sa
         * validation : une suppression qui échouait laissait `bot.reset` en annoncer plus.
         */
        const found = await conversations(ownerUserId, agentId, transaction);
        for (const channelId of found.mine)
          if (await softDeleteChannel(transaction, actor, channelId))
            removed.push(channelId);
        const sources = await transaction
          .select({
            id: memorySources.id,
            toolRef: memorySources.toolRef,
            enabled: memorySources.enabled,
          })
          .from(memorySources)
          .where(
            and(
              eq(memorySources.ownerUserId, ownerUserId),
              eq(memorySources.agentId, agentId),
            ),
          );
        for (const source of sources)
          if (!source.enabled)
            await recordOptOut(transaction, {
              ownerUserId,
              agentId,
              feature: "memory_source",
              scope: sourceServerId(source.toolRef),
            });
        const memories =
          sources.length === 0
            ? []
            : await transaction
                .select({ id: personalMemories.id })
                .from(personalMemories)
                .where(
                  and(
                    eq(personalMemories.ownerUserId, ownerUserId),
                    inArray(
                      personalMemories.sourceId,
                      sources.map((source) => source.id),
                    ),
                    isNull(personalMemories.deletedAt),
                  ),
                );
        // Memories go with their source through the foreign key.
        await transaction
          .delete(memorySources)
          .where(
            and(
              eq(memorySources.ownerUserId, ownerUserId),
              eq(memorySources.agentId, agentId),
            ),
          );
        const deletedRoutines = await transaction
          .delete(routines)
          .where(
            and(
              eq(routines.ownerUserId, ownerUserId),
              eq(routines.agentId, agentId),
            ),
          )
          .returning({ id: routines.id });
        const deletedGoals = await transaction
          .delete(responsibilities)
          .where(
            and(
              eq(responsibilities.ownerUserId, ownerUserId),
              eq(responsibilities.agentId, agentId),
            ),
          )
          .returning({ id: responsibilities.id });
        const followUps = await transaction
          .update(workItems)
          .set({
            finishedAt: sql`now()`,
            claimedBy: null,
            leaseUntil: null,
            lastError: "Cancelled by reset",
            updatedAt: sql`now()`,
          })
          .where(pendingFollowUps(ownerUserId, agentId))
          .returning({ key: workItems.key });
        const formed = await transaction
          .delete(personalMemories)
          .where(formedMemories(ownerUserId, agentId))
          .returning({ id: personalMemories.id });
        const settings = await transaction
          .select({
            id: proactiveSettings.id,
            enabled: proactiveSettings.enabled,
          })
          .from(proactiveSettings)
          .where(research(ownerUserId, agentId));
        if (settings.some((setting) => !setting.enabled))
          await recordOptOut(transaction, {
            ownerUserId,
            agentId,
            feature: "proactive_research",
          });
        if (settings.length > 0) {
          const ids = settings.map((setting) => setting.id);
          // A run already queued for the setting would find it gone; cancel it rather than fail it.
          await transaction
            .update(workItems)
            .set({
              finishedAt: sql`now()`,
              claimedBy: null,
              leaseUntil: null,
              lastError: "Cancelled by reset",
              updatedAt: sql`now()`,
            })
            .where(
              and(
                eq(workItems.kind, PROACTIVE_RUN_KIND),
                isNull(workItems.finishedAt),
                inArray(sql<string>`${workItems.payload}->>'settingId'`, ids),
              ),
            );
          // Suggestions go with their setting through the foreign key.
          await transaction
            .delete(proactiveSuggestions)
            .where(inArray(proactiveSuggestions.settingId, ids));
          await transaction
            .delete(proactiveSettings)
            .where(inArray(proactiveSettings.id, ids));
        }
        const revoked = await transaction
          .update(approvalRules)
          .set({ revokedAt: sql`now()` })
          .where(standingApprovals(ownerUserId, agentId))
          .returning({ id: approvalRules.id });
        const plan: ResetPlan = {
          conversations: removed.length,
          sharedConversationsKept: found.kept,
          memorySources: sources.length,
          memories: memories.length,
          routines: deletedRoutines.length,
          responsibilities: deletedGoals.length,
          followUps: followUps.length,
          formedMemories: formed.length,
          backgroundResearch: settings.length,
          standingApprovals: revoked.length,
        };
        await inscrire?.(transaction, plan);
        return plan;
      });
      for (const channelId of removed)
        await afterDeleted?.(channelId).catch((error: unknown) =>
          console.error(
            JSON.stringify({
              type: "subthread-purge-failed",
              channelId,
              error: reasonWithoutStatement(error),
            }),
          ),
        );
      return deleted;
    },
  };
}
