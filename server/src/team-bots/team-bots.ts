/**
 * Team Bots: one Bot, published by its owner, used by teammates in chats of their own.
 *
 * WHO SEES IT. `teamBotAccess` is the one rule, added to the same SQL gate that already admits public
 * Bots and a person's own (`profile-store.ts` `accessFilter`, `runtime-agents.ts`), so the roster, the
 * runtime, handoffs and groups all see a Team Bot exactly where its publication says. No publication
 * row, no access: unpublishing is one delete.
 *
 * PRIVATE CHATS. A teammate's conversation is an ordinary channel of their own, and channels are
 * membership-scoped, so the owner cannot read it and it cannot read theirs. Nothing here changes that.
 *
 * WHOSE ACCOUNTS. Escouade (#601) : jamais le compte d'un autre. A Team Bot reaches a connected app on
 * the account of the person asking, never on its owner's — whoever gave it the app, administrator or
 * owner, and whatever the app: a catalogue entry, a server added by address, a brokered app. A
 * teammate's own account is used only with their consent: Allow once, Always allow for this Bot, or
 * Skip. Everything else about the call (grant, policy, approvals, audit) is still decided as the
 * teammate who is asking. Upstream, an administrator's grant put the call on the owner's account
 * wherever the owner had connected the app: anybody who could reach the Bot then read the owner's
 * Google Drive (spec 17, question 8).
 */
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { capabilityRefusal } from "../admin/capabilities";
import { enterpriseControls } from "../admin/controls";
import type { AgentActor } from "../agents/profile-types";
import type { Database } from "../db/client";
import { agents, userRoles, users } from "../db/schema/core";
import { agentProfiles } from "../db/schema/coworker";
import {
  teamBotAssignments,
  teamBotAudience,
  teamBotConsentDefaults,
  teamBotConsents,
  teamBotPublications,
} from "../db/schema/team-bots";
import { PluginRefusedError } from "../plugins/store";
import {
  assignedCondition,
  describedForTeam,
  hasTeamBotPublication,
  PLACEHOLDER_BOT_NAMES,
  teamBotAccess,
  visibleProfile,
} from "./access";

export { teamBotAccess } from "./access";

/** Prefix a consent refusal carries, so a chat can draw the card instead of the sentence. */
export const TEAM_BOT_CONSENT_MARKER = "[team-bot-consent]";

export class TeamBotRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TeamBotRefusedError";
  }
}
/** The person may not publish Team Bots at all: an administrator turned the switch off. */
export class TeamBotForbiddenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TeamBotForbiddenError";
  }
}

export class TeamBotNotFoundError extends Error {
  constructor() {
    super("That Team Bot was not found.");
    this.name = "TeamBotNotFoundError";
  }
}

export type TeamBotSummary = {
  id: string;
  name: string;
  title: string;
  roleDescription: string;
  ownerUserId: string | null;
  audience: "team" | "people";
  publishedAt: string;
  assigned: boolean;
};

export type TeamBotConsentDecision =
  | "allow_once"
  | "allow_always"
  | "allow_all_team_bots"
  | "skip";

/** One consent card a run raised: which Team Bot, which of the person's own accounts, and why. */
export type TeamBotConsentAsk = {
  botId: string;
  serverId: string;
  message: string;
};

/** Which servers a person has connected an account on, as the plugin store records it. */
export type ConnectionReader = (userId: string) => Promise<Set<string>>;

export function createTeamBots(options: {
  database: Database;
  singleUser?: boolean;
  /** Every server this person has their own account connected on (OAuth or brokered). */
  connectedServers: ConnectionReader;
}) {
  const { database, connectedServers } = options;
  /**
   * Cards raised while a server-run turn was listening for them, keyed by person and Bot. A browser
   * chat draws the card from the tool result itself; a group turn has no browser, so it collects
   * them here and puts the card in the shared transcript.
   */
  const listening = new Map<string, TeamBotConsentAsk[]>();

  async function publication(botId: string) {
    const [row] = await database
      .select({
        agentId: teamBotPublications.agentId,
        audience: teamBotPublications.audience,
        ownerUserId: agentProfiles.ownerUserId,
      })
      .from(teamBotPublications)
      .innerJoin(
        agentProfiles,
        eq(agentProfiles.agentId, teamBotPublications.agentId),
      )
      .where(
        and(
          eq(teamBotPublications.agentId, botId),
          isNull(agentProfiles.deletedAt),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  /**
   * #1197. Un outil reste chargé tout le tour, même après le retrait du partage.
   * Relire ensemble la visibilité et la publication au lieu de confondre une
   * publication disparue avec un collègue utilisable sans accord. En mode
   * individuel la personne est administratrice, comme dans le chargeur du tour.
   */
  async function accessibleBot(actorId: string, botId: string) {
    const [bot] = await database
      .select({
        owner: agentProfiles.ownerUserId,
        published: hasTeamBotPublication(agentProfiles.agentId),
      })
      .from(agentProfiles)
      .where(
        and(
          eq(agentProfiles.agentId, botId),
          isNull(agentProfiles.deletedAt),
          options.singleUser
            ? undefined
            : or(
                visibleProfile(actorId),
                sql`exists (select 1 from ${userRoles}
                   where ${userRoles.userId} = ${actorId} and ${userRoles.role} = 'admin')`,
              ),
        ),
      )
      .limit(1);
    return bot;
  }

  /** The Bot as its owner, for owner-only acts; administrators may unpublish and assign. */
  async function owned(actor: AgentActor, botId: string, allowAdmin: boolean) {
    const [row] = await database
      .select({
        id: agents.id,
        name: agents.name,
        roleDescription: agentProfiles.roleDescription,
        ownerUserId: agentProfiles.ownerUserId,
      })
      .from(agents)
      .innerJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
      .where(and(eq(agents.id, botId), isNull(agentProfiles.deletedAt)))
      .limit(1);
    if (!row) throw new TeamBotNotFoundError();
    if (row.ownerUserId !== actor.id && !(allowAdmin && actor.role === "admin"))
      throw new TeamBotNotFoundError();
    return row;
  }

  /**
   * What a call to `ref` through `botId` needs from the person asking, and what they gave.
   *
   * `free` where nothing is asked: a Bot that is not somebody else's published Team Bot, or a server
   * the asker has no personal account on. Otherwise the asker's own account is used, and only with
   * their consent: `standing` (Always allow, for this Bot or every Bot), `once` (Allow once, not yet
   * spent), or `missing`.
   */
  async function consentFor(
    actorId: string,
    botId: string,
    ref: string,
  ): Promise<
    | { needed: false }
    | { needed: true; serverId: string; given: "standing" | "once" | "missing" }
  > {
    const bot = await accessibleBot(actorId, botId);
    if (!bot)
      throw new PluginRefusedError(
        "Vous n'avez plus accès à ce collègue IA. Choisissez un autre collègue pour continuer.",
        null,
      );
    if (!bot.published || !bot.owner || bot.owner === actorId)
      return { needed: false };
    const serverId = ref.split("/")[0] ?? "";
    if (!(await connectedServers(actorId)).has(serverId))
      return { needed: false };
    const [consent] = await database
      .select({ decision: teamBotConsents.decision })
      .from(teamBotConsents)
      .where(
        and(
          eq(teamBotConsents.userId, actorId),
          eq(teamBotConsents.agentId, botId),
          eq(teamBotConsents.serverId, serverId),
        ),
      )
      .limit(1);
    if (consent?.decision === "always")
      return { needed: true, serverId, given: "standing" };
    const [everyBot] = await database
      .select({ serverId: teamBotConsentDefaults.serverId })
      .from(teamBotConsentDefaults)
      .where(
        and(
          eq(teamBotConsentDefaults.userId, actorId),
          eq(teamBotConsentDefaults.serverId, serverId),
        ),
      )
      .limit(1);
    if (everyBot) return { needed: true, serverId, given: "standing" };
    return {
      needed: true,
      serverId,
      given: consent?.decision === "once" ? "once" : "missing",
    };
  }

  /** The consent card's refusal, raised for a listening group turn too. Nothing is sent. */
  function consentRefusal(actorId: string, botId: string, serverId: string) {
    const message = `This Team Bot wants to use your own ${serverId} account. Choose Allow once, Always allow, or Skip, then ask again.`;
    listening.get(`${actorId}\n${botId}`)?.push({ botId, serverId, message });
    return new PluginRefusedError(
      `${TEAM_BOT_CONSENT_MARKER}${JSON.stringify({ botId, serverId })} ${message}`,
      null,
    );
  }

  return {
    teamBotAccess,

    /**
     * Whose account a Team Bot's call to `ref` goes out on, for the person asking: always theirs.
     *
     * The answer is the asker or a refusal, never anybody else. Straight through for anything that
     * is not a Team Bot or is theirs, and for a server the asker has no personal account on: either
     * a shared credential reaches the same place whoever asks, or the call stops at the gate and the
     * card offers them Connect. On their own account through somebody else's Team Bot, only with a
     * standing or one-time consent; without one the call is refused with the card's marker, and
     * nothing is sent.
     *
     * A ONE-TIME CONSENT IS READ HERE, NOT SPENT. Escouade (#601) : it is spent by
     * {@link spendOneTimeConsent}, which the gate calls once the call has passed the grant, the rules
     * and the person's validation, as it goes out (`beforeVendorCall`, `plugin-store/calls.ts`).
     * Upstream spent it here, before any of those: a call a rule refused, or a write waiting for the
     * person's validation, used up the consent, and a validated write could never go out on Allow
     * once. Every path that resolves the account with this must hand that spender to the call.
     *
     * NEVER THE OWNER'S. Escouade (#601) : the owner's connection is not asked about, whoever gave
     * the Bot the app. Upstream, an administrator's grant sent the call out on the owner's account
     * wherever the owner had connected the app, which made every person who could reach the Bot a
     * reader of the owner's Google Drive, or of a server the owner added by address. The gate keeps
     * the same rule as a last lock: `callTool` refuses any call that names another person's account
     * (`another_persons_account`, `plugin-store/calls.ts`).
     */
    credentialActorFor(actorId: string, botId: string) {
      return async (ref: string): Promise<string> => {
        const consent = await consentFor(actorId, botId, ref);
        if (consent.needed && consent.given === "missing")
          throw consentRefusal(actorId, botId, consent.serverId);
        return actorId;
      };
    },

    /**
     * Spend the asker's one-time consent for `ref` through `botId`, as the call goes out.
     *
     * Escouade (#601) : called by the gate after the grant, the rules and the person's validation,
     * just before the vendor (`beforeVendorCall`, `plugin-store/calls.ts`), so a call stopped before
     * then leaves the consent where it was. Nothing to spend where no consent is asked or a standing
     * one holds. Spent by exactly one call: whichever call deletes it is the one that may go, and
     * any other, or a call whose consent was withdrawn since {@link credentialActorFor} read it, is
     * refused with the card before anything is sent.
     *
     * A read the gate makes before the person's validation card (`readBeforeApproval`) belongs to
     * the call it prepares: it goes out on the consent this spends, and does not spend it itself.
     */
    spendOneTimeConsent(actorId: string, botId: string) {
      return async (ref: string): Promise<void> => {
        const consent = await consentFor(actorId, botId, ref);
        if (!consent.needed || consent.given === "standing") return;
        if (consent.given === "once") {
          const spent = await database
            .delete(teamBotConsents)
            .where(
              and(
                eq(teamBotConsents.userId, actorId),
                eq(teamBotConsents.agentId, botId),
                eq(teamBotConsents.serverId, consent.serverId),
                eq(teamBotConsents.decision, "once"),
              ),
            )
            .returning({ serverId: teamBotConsents.serverId });
          if (spent.length) return;
        }
        throw consentRefusal(actorId, botId, consent.serverId);
      };
    },

    /**
     * For a check-in, which nobody is watching: which of this Bot's tools go out on the asker's OWN
     * account without asking them anything. Null when the Bot is theirs or nobody's Team Bot, where
     * every call already does.
     *
     * {@link credentialActorFor}'s answer, read without acting on it. That one raises a card, and a
     * one-time consent is spent by the call it lets go: both need a person present. So here a one-time consent is no
     * (it was for one call they made), no consent is no, and a standing consent, for this Bot or
     * every Bot, is yes. The owner's connection is not asked about, as it is not there (#601).
     */
    async unaskedOwnAccount(
      actorId: string,
      botId: string,
    ): Promise<((ref: string) => Promise<boolean>) | null> {
      const bot = await accessibleBot(actorId, botId);
      if (!bot) return async () => false;
      if (!bot.published || !bot.owner || bot.owner === actorId) return null;
      return async (ref) => {
        const serverId = ref.split("/")[0] ?? "";
        const [consent] = await database
          .select({ decision: teamBotConsents.decision })
          .from(teamBotConsents)
          .where(
            and(
              eq(teamBotConsents.userId, actorId),
              eq(teamBotConsents.agentId, botId),
              eq(teamBotConsents.serverId, serverId),
            ),
          )
          .limit(1);
        if (consent?.decision === "always") return true;
        const [everyBot] = await database
          .select({ serverId: teamBotConsentDefaults.serverId })
          .from(teamBotConsentDefaults)
          .where(
            and(
              eq(teamBotConsentDefaults.userId, actorId),
              eq(teamBotConsentDefaults.serverId, serverId),
            ),
          )
          .limit(1);
        return everyBot !== undefined;
      };
    },

    /**
     * Listen for consent cards this person's turns with this Bot raise, until the returned function
     * is called; it returns them once each.
     */
    listenForConsent(
      actorId: string,
      botId: string,
    ): () => TeamBotConsentAsk[] {
      const key = `${actorId}\n${botId}`;
      const asks: TeamBotConsentAsk[] = [];
      listening.set(key, asks);
      return () => {
        if (listening.get(key) === asks) listening.delete(key);
        return asks.filter(
          (ask, index) =>
            asks.findIndex((other) => other.serverId === ask.serverId) ===
            index,
        );
      };
    },

    /** Record a teammate's answer to a consent card. Skip clears any earlier answer. */
    async consent(
      actor: AgentActor,
      botId: string,
      serverId: string,
      decision: TeamBotConsentDecision,
    ) {
      const scope = and(
        eq(teamBotConsents.userId, actor.id),
        eq(teamBotConsents.agentId, botId),
        eq(teamBotConsents.serverId, serverId),
      );
      if (decision === "skip") {
        await database.delete(teamBotConsents).where(scope);
        return;
      }
      if (!(await accessibleBot(actor.id, botId))?.published)
        throw new TeamBotNotFoundError();
      if (decision === "allow_all_team_bots") {
        await database
          .insert(teamBotConsentDefaults)
          .values({ userId: actor.id, serverId })
          .onConflictDoNothing();
        return;
      }
      const value = decision === "allow_always" ? "always" : "once";
      await database
        .insert(teamBotConsents)
        .values({ userId: actor.id, agentId: botId, serverId, decision: value })
        .onConflictDoUpdate({
          target: [
            teamBotConsents.userId,
            teamBotConsents.agentId,
            teamBotConsents.serverId,
          ],
          set: { decision: value, updatedAt: new Date() },
        });
    },

    /** Settings: forget every consent this person has given any Team Bot. */
    async clearConsents(actor: AgentActor) {
      await database
        .delete(teamBotConsents)
        .where(eq(teamBotConsents.userId, actor.id));
      await database
        .delete(teamBotConsentDefaults)
        .where(eq(teamBotConsentDefaults.userId, actor.id));
    },

    async publish(
      actor: AgentActor,
      botId: string,
      input: {
        audience: "team" | "people";
        emails: string[];
        groups: string[];
      },
    ) {
      // The "Team Bots" switch, here rather than only at the HTTP gate, so every caller meets it.
      // Fails closed when the controls cannot be read.
      const controls = enterpriseControls();
      if (controls) {
        const allowed = await controls
          .capabilityFor(actor.id, "teamBots")
          .catch(() => false);
        if (!allowed)
          throw new TeamBotForbiddenError(capabilityRefusal("teamBots"));
      }
      const bot = await owned(actor, botId, false);
      // A teammate cannot tell an undescribed Bot from any other, so it is not published.
      if (
        !bot.roleDescription.trim() ||
        (PLACEHOLDER_BOT_NAMES as readonly string[]).includes(
          bot.name.trim().toLowerCase(),
        )
      )
        throw new TeamBotRefusedError(
          "Give this Bot a name and a description before publishing it to your team.",
        );
      const emails = [
        ...new Set(input.emails.map((email) => email.trim().toLowerCase())),
      ].filter(Boolean);
      const people = emails.length
        ? await database
            .select({ id: users.id, email: users.email })
            .from(users)
            .where(inArray(sql`lower(${users.email})`, emails))
        : [];
      const missing = emails.filter(
        (email) => !people.some((row) => row.email.toLowerCase() === email),
      );
      if (missing.length)
        throw new TeamBotRefusedError(
          `Nobody has signed in here as ${missing.join(", ")}.`,
        );
      const groups = [
        ...new Set(input.groups.map((group) => group.trim())),
      ].filter(Boolean);
      if (input.audience === "people" && !people.length && !groups.length)
        throw new TeamBotRefusedError(
          "Name at least one person or group, or publish to the whole team.",
        );
      await database.transaction(async (tx) => {
        await tx
          .insert(teamBotPublications)
          .values({
            agentId: botId,
            publishedBy: actor.id,
            audience: input.audience,
          })
          .onConflictDoUpdate({
            target: teamBotPublications.agentId,
            set: { audience: input.audience, publishedBy: actor.id },
          });
        await tx
          .delete(teamBotAudience)
          .where(eq(teamBotAudience.agentId, botId));
        const rows = [
          ...people.map((person) => ({
            agentId: botId,
            kind: "user" as const,
            value: person.id,
          })),
          ...groups.map((group) => ({
            agentId: botId,
            kind: "group" as const,
            value: group,
          })),
        ];
        if (input.audience === "people" && rows.length)
          await tx.insert(teamBotAudience).values(rows);
      });
    },

    /** Teammates lose access until it is published again. Assignments wait, inert. */
    async unpublish(actor: AgentActor, botId: string) {
      await owned(actor, botId, true);
      await database
        .delete(teamBotPublications)
        .where(eq(teamBotPublications.agentId, botId));
    },

    async assign(actor: AgentActor, botId: string, groupName: string) {
      if (actor.role !== "admin")
        throw new TeamBotRefusedError("Only an admin can assign Team Bots.");
      if (!(await publication(botId)))
        throw new TeamBotRefusedError("Publish this Bot before assigning it.");
      const group = groupName.trim();
      if (!group) throw new TeamBotRefusedError("Name a group, or * for all.");
      await database
        .insert(teamBotAssignments)
        .values({ agentId: botId, groupName: group, assignedBy: actor.id })
        .onConflictDoNothing();
    },

    async unassign(actor: AgentActor, botId: string, groupName: string) {
      if (actor.role !== "admin")
        throw new TeamBotRefusedError("Only an admin can assign Team Bots.");
      await database
        .delete(teamBotAssignments)
        .where(
          and(
            eq(teamBotAssignments.agentId, botId),
            eq(teamBotAssignments.groupName, groupName),
          ),
        );
    },

    /** Whether this is a Team Bot somebody else published, where this person's accounts need their consent. */
    async publishedByAnother(actorId: string, botId: string): Promise<boolean> {
      const owner = (await publication(botId))?.ownerUserId;
      return Boolean(owner) && owner !== actorId;
    },

    /** Whether this Bot is in this person's sidebar by assignment, which they cannot hide. */
    async isAssignedTo(actorId: string, botId: string): Promise<boolean> {
      const [row] = await database
        .select({ agentId: teamBotPublications.agentId })
        .from(teamBotPublications)
        .where(
          and(
            eq(teamBotPublications.agentId, botId),
            assignedCondition(actorId),
          ),
        )
        .limit(1);
      return Boolean(row);
    },

    /** The Team Bots this person may use, their own publications, and each one's settings. */
    async list(actor: AgentActor) {
      const rows = await database
        .select({
          id: agents.id,
          name: agents.name,
          title: agentProfiles.title,
          roleDescription: agentProfiles.roleDescription,
          ownerUserId: agentProfiles.ownerUserId,
          audience: teamBotPublications.audience,
          publishedAt: teamBotPublications.publishedAt,
          assigned: sql<boolean>`${assignedCondition(actor.id)}`,
          described: sql<boolean>`${describedForTeam}`,
        })
        .from(teamBotPublications)
        .innerJoin(agents, eq(agents.id, teamBotPublications.agentId))
        .innerJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
        .where(
          and(
            isNull(agentProfiles.deletedAt),
            actor.role === "admin"
              ? undefined
              : or(
                  eq(agentProfiles.ownerUserId, actor.id),
                  teamBotAccess(actor.id, teamBotPublications.agentId),
                ),
          ),
        )
        .orderBy(agents.name);
      const ids = rows.map((row) => row.id);
      const [audience, assignments] = ids.length
        ? await Promise.all([
            database
              .select({
                agentId: teamBotAudience.agentId,
                kind: teamBotAudience.kind,
                value: teamBotAudience.value,
                email: users.email,
              })
              .from(teamBotAudience)
              .leftJoin(
                users,
                and(
                  eq(teamBotAudience.kind, "user"),
                  eq(users.id, teamBotAudience.value),
                ),
              )
              .where(inArray(teamBotAudience.agentId, ids)),
            database
              .select()
              .from(teamBotAssignments)
              .where(inArray(teamBotAssignments.agentId, ids)),
          ])
        : [[], []];
      return rows.map((row) => {
        const manages = row.ownerUserId === actor.id || actor.role === "admin";
        return {
          id: row.id,
          name: row.name,
          title: row.title,
          roleDescription: row.roleDescription,
          mine: row.ownerUserId === actor.id,
          audience: row.audience,
          publishedAt: row.publishedAt.toISOString(),
          assigned: Boolean(row.assigned),
          /** False while its name or description would leave teammates unable to tell it apart. */
          visibleToTeam: Boolean(row.described),
          // Who it reaches is the owner's and administrators' business, not every teammate's.
          ...(manages
            ? {
                people: audience
                  .filter((a) => a.agentId === row.id && a.kind === "user")
                  .map((a) => a.email ?? a.value),
                groups: audience
                  .filter((a) => a.agentId === row.id && a.kind === "group")
                  .map((a) => a.value),
                assignments: assignments
                  .filter((a) => a.agentId === row.id)
                  .map((a) => a.groupName),
              }
            : {}),
        };
      });
    },

    /** The owner's own Bots that could be published, for the publish list. */
    async publishable(actor: AgentActor) {
      return database
        .select({
          id: agents.id,
          name: agents.name,
          title: agentProfiles.title,
        })
        .from(agents)
        .innerJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
        .leftJoin(
          teamBotPublications,
          eq(teamBotPublications.agentId, agents.id),
        )
        .where(
          and(
            eq(agentProfiles.ownerUserId, actor.id),
            isNull(agentProfiles.deletedAt),
            isNull(teamBotPublications.agentId),
          ),
        )
        .orderBy(agents.name);
    },
  };
}
export type TeamBots = ReturnType<typeof createTeamBots>;
