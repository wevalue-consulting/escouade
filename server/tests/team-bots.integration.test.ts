import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { computerAccessCheck } from "../src/agents/computer-access";
import { runsIsolated } from "../src/agents/isolation";
import {
  AgentAssignedError,
  createAgentProfileStore,
} from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import { createChannelStore } from "../src/channels/routes";
import { createThreadIdentity } from "../src/channels/thread-identity";
import {
  botOwnership,
  createComputerSeatResolver,
} from "../src/computer/computer-key";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  channels,
  channelThreads,
  userRoles,
  users,
} from "../src/db/schema";
import { PluginRefusedError } from "../src/plugins/store";
import {
  createTeamBots,
  TEAM_BOT_CONSENT_MARKER,
  TeamBotNotFoundError,
  TeamBotRefusedError,
} from "../src/team-bots/team-bots";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const profiles = createAgentProfileStore(
  database,
  new URL("https://managed.example.test/ag-ui"),
);
const channelStore = createChannelStore(
  database,
  profiles,
  createThreadIdentity("test-deployment"),
);
const prefix = `team-bots-${randomUUID()}`;
const createdUsers: string[] = [];
const createdAgents: string[] = [];
const createdChannels: string[] = [];
/** Which servers each person has their own account on, for the consent rule. */
const connected = new Map<string, Set<string>>();
const teamBots = createTeamBots({
  database,
  connectedServers: async (userId) => connected.get(userId) ?? new Set(),
});

afterEach(async () => {
  for (const id of createdChannels.splice(0)) {
    await database
      .delete(channelThreads)
      .where(eq(channelThreads.channelId, id));
    await database.delete(channels).where(eq(channels.id, id));
  }
  const ids = createdAgents.splice(0);
  if (ids.length) {
    await database
      .delete(agentProfiles)
      .where(inArray(agentProfiles.agentId, ids));
    await database.delete(agents).where(inArray(agents.id, ids));
  }
  for (const id of createdUsers.splice(0))
    await database.delete(users).where(eq(users.id, id));
  connected.clear();
});
afterAll(async () => {
  await database.$client.close();
});

async function person(
  role: AgentActor["role"] = "user",
  groups: string[] = [],
): Promise<AgentActor & { email: string }> {
  const id = `${prefix}-user-${randomUUID()}`;
  const email = `${id}@example.test`;
  await database
    .insert(users)
    .values({ id, email, name: "Team Bot Test", groups });
  createdUsers.push(id);
  return { id, role, email };
}
async function privateBot(owner: AgentActor, roleDescription = "Answers.") {
  const profile = await profileStore().create(owner, {
    name: "Release Helper",
    title: "Releases",
    roleDescription,
    visibility: "private",
  });
  createdAgents.push(profile.id);
  return profile.id;
}
const profileStore = () => profiles;

describe("Team Bots in PostgreSQL", () => {
  test("a teammate chats with a Team Bot but cannot watch or drive its owner's computer", async () => {
    const owner = await person();
    const teammate = await person();
    const admin = await person("admin");
    const bot = await privateBot(owner);
    await teamBots.publish(owner, bot, {
      audience: "team",
      emails: [],
      groups: [],
    });
    // The teammate can see and use the Bot...
    expect(await profiles.get(teammate, bot)).not.toBeNull();
    // ...but the computer, which carries the owner's signed-in browser, stays with the owner.
    const mayUseComputer = computerAccessCheck(profiles);
    expect(await mayUseComputer(teammate, bot)).toBe(false);
    expect(await mayUseComputer(owner, bot)).toBe(true);
    expect(await mayUseComputer(admin, bot)).toBe(true);
    // The check the computer routes were given before: seeing the Bot was enough.
    const canUseBot = async (actor: AgentActor, botId: string) =>
      (await profiles.get(actor, botId)) !== null;
    expect(await canUseBot(teammate, bot)).toBe(true);
  });

  test("the owner's Team Bot runs on the owner's own computer, carrying its old login", async () => {
    const owner = await person();
    const teammate = await person();
    const bot = await privateBot(owner);
    await teamBots.publish(owner, bot, {
      audience: "team",
      emails: [],
      groups: [],
    });
    const seats = createComputerSeatResolver({
      runsIsolated: (botId, personId) =>
        runsIsolated(database, botId, personId),
      bot: botOwnership(database),
      canIsolate: true,
    });
    // The owner, whose computer it is: their own, and the Bot's profile from before is theirs.
    expect(await seats.seatFor(bot, owner.id)).toEqual({
      botId: bot,
      key: { kind: "person", personId: owner.id },
      inheritsProfile: true,
    });
    // Teammates still get no computer: the access check above refuses them before any seat is
    // asked for. Were one asked, it would be their own and never inherit the owner's login.
    expect(await seats.seatFor(bot, teammate.id)).toEqual({
      botId: bot,
      key: { kind: "person", personId: teammate.id },
    });
  });

  test("publishing reaches the team, named people or groups, and unpublishing takes it away", async () => {
    const owner = await person();
    const teammate = await person();
    const engineer = await person("user", ["eng"]);
    const bot = await privateBot(owner);
    expect(await profiles.get(teammate, bot)).toBeNull();

    await teamBots.publish(owner, bot, {
      audience: "team",
      emails: [],
      groups: [],
    });
    expect(await profiles.get(teammate, bot)).not.toBeNull();
    expect(await profiles.get(engineer, bot)).not.toBeNull();
    // Somebody else's to a teammate, so their accounts need consent; never to its owner.
    expect(await teamBots.publishedByAnother(teammate.id, bot)).toBe(true);
    expect(await teamBots.publishedByAnother(owner.id, bot)).toBe(false);

    await teamBots.publish(owner, bot, {
      audience: "people",
      emails: [teammate.email.toUpperCase()],
      groups: [],
    });
    expect(await profiles.get(teammate, bot)).not.toBeNull();
    expect(await profiles.get(engineer, bot)).toBeNull();

    await teamBots.publish(owner, bot, {
      audience: "people",
      emails: [],
      groups: ["eng"],
    });
    expect(await profiles.get(teammate, bot)).toBeNull();
    expect(await profiles.get(engineer, bot)).not.toBeNull();

    await teamBots.unpublish(owner, bot);
    expect(await profiles.get(engineer, bot)).toBeNull();
    expect(await teamBots.publishedByAnother(teammate.id, bot)).toBe(false);
    // Only the owner publishes, and an undescribed Bot is not published at all.
    await expect(
      teamBots.publish(teammate, bot, {
        audience: "team",
        emails: [],
        groups: [],
      }),
    ).rejects.toThrow();
    const bare = await privateBot(owner, "  ");
    await expect(
      teamBots.publish(owner, bare, {
        audience: "team",
        emails: [],
        groups: [],
      }),
    ).rejects.toThrow(TeamBotRefusedError);
  });

  test("a teammate's chat is private from the owner, and the Bot can join the teammate's group", async () => {
    const owner = await person();
    const teammate = await person();
    const bot = await privateBot(owner);
    await teamBots.publish(owner, bot, {
      audience: "team",
      emails: [],
      groups: [],
    });
    const chat = await channelStore.create(teammate, [bot]);
    createdChannels.push(chat.id);
    expect(await channelStore.get(teammate, chat.id)).not.toBeNull();
    expect(await channelStore.get(owner, chat.id)).toBeNull();

    const own = await privateBot(teammate);
    const group = await channelStore.create(teammate, [bot, own]);
    createdChannels.push(group.id);
    expect(group.agentIds.sort()).toEqual([bot, own].sort());
  });

  test("an administrator's assignment reaches a group's sidebars and cannot be hidden", async () => {
    const owner = await person();
    const admin = await person("admin");
    const member = await person("user", ["support"]);
    const outsider = await person();
    const bot = await privateBot(owner);
    await expect(teamBots.assign(admin, bot, "support")).rejects.toThrow(
      TeamBotRefusedError,
    );
    await teamBots.publish(owner, bot, {
      audience: "people",
      emails: [],
      groups: ["nobody"],
    });
    await expect(teamBots.assign(member, bot, "support")).rejects.toThrow(
      TeamBotRefusedError,
    );
    await teamBots.assign(admin, bot, "support");
    expect(await teamBots.isAssignedTo(member.id, bot)).toBe(true);
    expect(await teamBots.isAssignedTo(outsider.id, bot)).toBe(false);
    expect(await profiles.get(member, bot)).not.toBeNull();
    expect(await profiles.get(outsider, bot)).toBeNull();
    await expect(profiles.setHidden(member, bot, true)).rejects.toThrow(
      AgentAssignedError,
    );
    const listed = await teamBots.list(member);
    expect(listed.find((row) => row.id === bot)).toMatchObject({
      assigned: true,
    });
    expect(listed.find((row) => row.id === bot)).not.toHaveProperty("people");
  });

  /*
   * Escouade (#601) : jamais le compte d'un autre. Upstream, the Bot reached its owner's account
   * wherever the owner had connected the app, for anybody who talked to it: a teammate read the
   * owner's Google Drive, or a server the owner had added by address. No account but the asker's,
   * whoever gave the Bot the app: here nobody did, which upstream read as an administrator's grant.
   */
  test("the Bot never reaches its owner's accounts, and a teammate's own only with consent", async () => {
    const owner = await person();
    const teammate = await person();
    const bot = await privateBot(owner);
    await teamBots.publish(owner, bot, {
      audience: "team",
      emails: [],
      groups: [],
    });
    // The owner connected Google Drive, and a server added by address (no catalogue entry).
    connected.set(owner.id, new Set(["google-drive", "github"]));
    const as = teamBots.credentialActorFor(teammate.id, bot);
    // The teammate has neither: their own account, which the call then asks them to connect.
    expect(await as("google-drive/search_files")).toBe(teammate.id);
    expect(await as("github/search")).toBe(teammate.id);
    expect(await as("shared-docs/search")).toBe(teammate.id);
    // Unasked, in a check-in: never on any account through the owner's connection.
    const unasked = await teamBots.unaskedOwnAccount(teammate.id, bot);
    expect(await unasked?.("google-drive/search_files")).toBe(false);
    expect(await unasked?.("github/search")).toBe(false);

    // Connected: still their own, behind their consent, never the owner's.
    connected.set(teammate.id, new Set(["google-drive", "github", "gmail"]));
    for (const ref of ["google-drive/search_files", "github/search"]) {
      const asked = await as(ref).catch((error: unknown) => error);
      expect(asked).toBeInstanceOf(PluginRefusedError);
      expect((asked as Error).message).toStartWith(TEAM_BOT_CONSENT_MARKER);
    }
    for (const serverId of ["google-drive", "github"]) {
      await teamBots.consent(teammate, bot, serverId, "allow_always");
      expect(await as(`${serverId}/search`)).toBe(teammate.id);
      expect(await unasked?.(`${serverId}/search`)).toBe(true);
    }
    // The owner's own calls are theirs, as on any Bot of their own.
    expect(
      await teamBots.credentialActorFor(
        owner.id,
        bot,
      )("google-drive/search_files"),
    ).toBe(owner.id);
    expect(await teamBots.credentialActorFor(owner.id, bot)("gmail/send")).toBe(
      owner.id,
    );

    const refusal = await as("gmail/send").catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(PluginRefusedError);
    expect((refusal as Error).message).toStartWith(TEAM_BOT_CONSENT_MARKER);

    await teamBots.consent(teammate, bot, "gmail", "allow_once");
    expect(await as("gmail/send")).toBe(teammate.id);
    // Escouade (#601) : lire le compte ne dépense pas l'accord d'une fois ; seul l'appel qui part le
    // dépense, une seule fois.
    expect(await as("gmail/send")).toBe(teammate.id);
    const spend = teamBots.spendOneTimeConsent(teammate.id, bot);
    await spend("gmail/send");
    await expect(spend("gmail/send")).rejects.toThrow(PluginRefusedError);
    await expect(as("gmail/send")).rejects.toThrow(PluginRefusedError);
    // Rien à dépenser là où rien n'est demandé : un serveur sans compte de la personne, son Bot.
    await spend("shared-docs/search");
    await teamBots.spendOneTimeConsent(owner.id, bot)("gmail/send");

    await teamBots.consent(teammate, bot, "gmail", "allow_always");
    expect(await as("gmail/send")).toBe(teammate.id);
    expect(await as("gmail/read")).toBe(teammate.id);
    await teamBots.consent(teammate, bot, "gmail", "skip");
    await expect(as("gmail/send")).rejects.toThrow(PluginRefusedError);
    await teamBots.consent(teammate, bot, "gmail", "allow_always");
    await teamBots.clearConsents(teammate);
    await expect(as("gmail/send")).rejects.toThrow(PluginRefusedError);
  });
  test("#1197 : les outils déjà chargés respectent le périmètre actuel et les accords existants", async () => {
    const owner = await person();
    const member = await person("user", ["Finances"]);
    const outsider = await person();
    const bot = await privateBot(owner);
    const read = teamBots.credentialActorFor(member.id, bot);
    const spend = teamBots.spendOneTimeConsent(member.id, bot);
    connected.set(member.id, new Set(["gmail"]));
    const publish = () =>
      teamBots.publish(owner, bot, {
        audience: "people",
        groups: ["Finances"],
        emails: [],
      });
    await publish();
    await expect(
      teamBots.consent(outsider, bot, "gmail", "allow_always"),
    ).rejects.toThrow(TeamBotNotFoundError);
    await teamBots.consent(member, bot, "gmail", "allow_once");
    await database
      .update(users)
      .set({ groups: [] })
      .where(eq(users.id, member.id));
    await expect(read("gmail/read")).rejects.toThrow(PluginRefusedError);
    await expect(read("shared-docs/search")).rejects.toThrow(
      PluginRefusedError,
    );
    await expect(spend("gmail/read")).rejects.toThrow(PluginRefusedError);
    expect(
      await (await teamBots.unaskedOwnAccount(member.id, bot))?.("gmail/read"),
    ).toBe(false);
    await teamBots.unpublish(owner, bot);
    await expect(read("gmail/read")).rejects.toThrow(PluginRefusedError);
    expect(await teamBots.credentialActorFor(owner.id, bot)("gmail/read")).toBe(
      owner.id,
    );
    await database
      .update(users)
      .set({ groups: ["Finances"] })
      .where(eq(users.id, member.id));
    await publish();
    expect(await read("gmail/read")).toBe(member.id);
    await spend("gmail/read");
    await expect(read("gmail/read")).rejects.toThrow(TEAM_BOT_CONSENT_MARKER);
    await teamBots.unpublish(owner, bot);
    await database
      .update(agentProfiles)
      .set({ visibility: "public", ownerUserId: null })
      .where(eq(agentProfiles.agentId, bot));
    expect(await read("gmail/read")).toBe(member.id);
    await database
      .update(agentProfiles)
      .set({ deletedAt: new Date() })
      .where(eq(agentProfiles.agentId, bot));
    await expect(read("gmail/read")).rejects.toThrow(PluginRefusedError);
  });

  test("#1197 : les accès d'administration sont relus, le mode individuel garde son accès", async () => {
    const bot = await privateBot(await person());
    const admin = await person("admin");
    await database
      .insert(userRoles)
      .values({ userId: admin.id, role: "admin" });
    const read = teamBots.credentialActorFor(admin.id, bot);
    expect(await read("shared-docs/search")).toBe(admin.id);
    await database.delete(userRoles).where(eq(userRoles.userId, admin.id));
    await expect(read("shared-docs/search")).rejects.toThrow(
      PluginRefusedError,
    );
    const local = createTeamBots({
      database,
      singleUser: true,
      connectedServers: async () => new Set(),
    });
    expect(
      await local.credentialActorFor(admin.id, bot)("shared-docs/search"),
    ).toBe(admin.id);
  });

  test("always allow for all Team Bots, and a Bot nobody described stays hidden", async () => {
    const owner = await person();
    const teammate = await person();
    const first = await privateBot(owner);
    const second = await privateBot(owner);
    for (const bot of [first, second])
      await teamBots.publish(owner, bot, {
        audience: "team",
        emails: [],
        groups: [],
      });
    connected.set(teammate.id, new Set(["gmail"]));
    await expect(
      teamBots.credentialActorFor(teammate.id, second)("gmail/send"),
    ).rejects.toThrow(PluginRefusedError);
    await teamBots.consent(teammate, first, "gmail", "allow_all_team_bots");
    expect(
      await teamBots.credentialActorFor(teammate.id, second)("gmail/send"),
    ).toBe(teammate.id);
    await teamBots.clearConsents(teammate);
    await expect(
      teamBots.credentialActorFor(teammate.id, second)("gmail/send"),
    ).rejects.toThrow(PluginRefusedError);

    // A published Bot whose description was later emptied, or that still has a placeholder name,
    // is invisible to teammates and says so to its owner.
    expect(await profiles.get(teammate, first)).not.toBeNull();
    await database
      .update(agentProfiles)
      .set({ roleDescription: "" })
      .where(eq(agentProfiles.agentId, first));
    expect(await profiles.get(teammate, first)).toBeNull();
    await database
      .update(agents)
      .set({ name: "New Bot" })
      .where(eq(agents.id, second));
    expect(await profiles.get(teammate, second)).toBeNull();
    const own = await teamBots.list(owner);
    expect(own.find((row) => row.id === first)?.visibleToTeam).toBe(false);
    const placeholder = await privateBot(owner);
    await database
      .update(agents)
      .set({ name: "Untitled" })
      .where(eq(agents.id, placeholder));
    await expect(
      teamBots.publish(owner, placeholder, {
        audience: "team",
        emails: [],
        groups: [],
      }),
    ).rejects.toThrow(TeamBotRefusedError);
  });
});
