/**
 * The enterprise controls, installed once per API server and enforced at the existing boundaries.
 *
 * WHERE EACH SWITCH IS ENFORCED (all fail closed):
 *
 * - The computer boundary (`evaluateActionPolicy`, through {@link setPolicyOverlay}): every browser,
 *   shell, file and MCP action a Bot takes. Use Bots, Cloud browser use, Cloud computer use, Cloud
 *   network access, the network policy for navigations, and the MCP allowlist.
 * - The HTTP gate (`admin/gate.ts`), in front of the routes a member uses: starting a run, publishing
 *   a Team Bot, granting a folder on their own machine, connecting Slack or Teams, saving a custom
 *   rule, using the password manager, and the model allowlist.
 * - The stores themselves, wrapped in place ({@link guardDeliveryStore}, {@link guardHostAccess}),
 *   so a path that never crosses the HTTP gate (a Bot's own tool call, OpenTag pairing) is refused
 *   the same way.
 *
 * The computer boundary is synchronous, so it answers from a snapshot of the rows held here and kept
 * current by LISTEN/NOTIFY on {@link ENTERPRISE_TOPIC} plus a one-minute re-read. A snapshot that
 * never loaded refuses everything it is asked about. Every async check reads the database fresh.
 */

import { isPersonBrowserId } from "@openbot/shared/openbot-browser";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import {
  type AuditStore,
  addAuditTap,
  DEPLOYMENT_INITIATOR,
  recordAuditEvent,
} from "../audit";
import { isConfiguredAdmin } from "../auth/roles";
import { botEgressPolicy } from "../browser/egress";
import { type ComputerKey, computerKeyText } from "../computer/computer-key";
import {
  type PolicyContext,
  type PolicyDecision,
  setPolicyOverlay,
} from "../computer/policy";
import {
  deliverEgressPolicies,
  type EgressPolicy,
  effectiveNetworkPolicy,
  egressDecision,
  notOnDeploymentAllowlist,
  pushEgressPolicies,
} from "../computer/policy-network";
import type { ComputerProvider } from "../computer/provider";
import type { Database } from "../db/client";
import { reasonWithoutStatement } from "../db/query-failure";
import { agentProfiles, agents } from "../db/schema";
import { isAlwaysOn } from "../plugins/personal-defaults";
import { searxngEndpoint } from "../plugins/searxng-address";
import type { ProactiveAdmin } from "../proactive/contracts";
import { createOtelEventExporter, type EventExporter } from "../telemetry/otel";
import { scrubCommand } from "../telemetry/scrub";
import {
  auMieux,
  type Inscription,
  inscription,
  ResteRefuseError,
  TraceRefuseeError,
} from "../trace-obligatoire";
import type { WebBotAuth } from "../web-bot-auth";
import { lastUsedByComputer, runningComputers } from "../work/culler";
import {
  type Capability,
  type CapabilityAnswer,
  type CapabilityRow,
  capabilityRefusal,
  DEFAULT_CAPABILITIES,
  type Member,
  resolveAllCapabilities,
  resolveCapability,
} from "./capabilities";
import {
  createEnterpriseStore,
  DEFAULT_ENTERPRISE_SETTINGS,
  ENTERPRISE_TOPIC,
  type EnterpriseSettings,
  type EnterpriseStore,
  type NetworkPolicyRow,
} from "./settings-store";

/** Action Recording keeps 90 days, as Grok Bot's does. */
export const ACTION_RECORD_RETENTION_DAYS = 90;

/**
 * The session advisory lock one server holds while it stops inactive computers. A single `bigint`
 * key; the instance lock (`verrou-instance.ts`, #198) is in the two-key space and cannot meet it.
 */
export const INACTIVE_COMPUTERS_LOCK = 4_192_011;

type Snapshot = {
  rows: CapabilityRow[];
  admins: Set<string>;
  groupsByUser: Map<string, string[]>;
  settings: EnterpriseSettings;
  network: NetworkPolicyRow[];
  loadedAt: Date;
};

export type EnterpriseDeps = {
  database: Database;
  databaseUrl: string;
  auditStore: AuditStore;
  provider?: ComputerProvider;
  computerToken?: string;
  /** Where a person's own OpenBot browser may go (browser/egress.ts): pushed to it instead of a Bot's policy, which says
   * where Bots may go. Absent, a person's browser is pushed `deny_all`, the answer for a computer with no policy. */
  personBrowserPolicy?: EgressPolicy;
  /**
   * A Bot's policy as it must be for now, from the one its owner is under: wider while a person records in the Bot's
   * browser, so the Recorder there reaches OpenBot and the gateway (browser/bot-browser.ts), and the Bot's own once
   * nobody does. Applied to every push of a Bot's policy, the periodic one and the push on wake, so neither takes the
   * Recorder's way out away mid-recording, and neither leaves it to the Bot afterwards. Absent: the owner's policy.
   */
  duringRecording?: (
    botId: string,
    policy: EgressPolicy,
  ) => Promise<EgressPolicy>;
  /**
   * Escouade (#112) : `AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS` (développement local seulement). Sans elle,
   * un collègue IA sous « tout autoriser » reçoit l'internet public et rien de plus
   * (`botEgressPolicy`) ; avec elle, tout. Absente : sans elle, le côté sûr.
   */
  allowPrivateHosts?: boolean;
  /** Pushed to every computer with its policy; see `computer/policy-network.ts`. */
  webBotAuth?: WebBotAuth;
  /** `provider/model` the built-in Bot runs on, for the model allowlist and usage view. */
  builtInModel?: string;
  /**
   * The model a person picked for the conversation behind a thread, when there is one they may use
   * (`channels/model-choice.ts`). A built-in run in that thread answers on it, so it is the model
   * the allowlist judges and the usage row names.
   */
  pickedModel?: (
    actorId: string,
    threadId: string,
  ) => Promise<string | undefined>;
  /** Offboarding: ends sessions and deny-lists, and retires what a person granted. */
  people?: {
    revoke: (userId: string, by: string) => Promise<unknown>;
    /*
     * Escouade (#522) : `notRecorded` n'est pas lu ici. L'annuaire n'a pas d'administrateur à qui le
     * dire : chaque inscription manquée est au journal du serveur (`connector-retire-not-recorded`,
     * et depuis #909 `identity-audit-write-failed` pour ses comptes reliés).
     */
    retireOwned: (userId: string, by: string) => Promise<unknown>;
    restore: (userId: string) => Promise<void>;
  };
  initialAdminEmails?: readonly string[];
  /**
   * The people's browsers' Recorders (recorder/wiring.ts): who holds a live connection, and the sign-out that ends a
   * person's. Turning SSO-required on ends them for the people it signs out. Absent where there is no Recorder.
   */
  recorders?: {
    holders: () => Promise<string[]>;
    /** What it resolves to (the rows the trail missed, #909) is not read: each is in the server's log. */
    signOut: (userId: string, ending: string) => Promise<unknown>;
  };
  env?: Record<string, string | undefined>;
};

export type EnterpriseControls = {
  store: EnterpriseStore;
  deps: EnterpriseDeps;
  exporter: EventExporter | undefined;
  snapshot: () => Snapshot | undefined;
  refresh: () => Promise<void>;
  capabilityFor: (userId: string, capability: Capability) => Promise<boolean>;
  capabilitiesFor: (userId: string) => Promise<Record<Capability, boolean>>;
  terminateMemberComputers: (
    userId: string,
    by: { id?: string; email: string },
  ) => Promise<{
    /** The computers stopped: `person:<id>`, and `bot:<id>` for each of their isolated Bots. */
    stopped: string[];
    failed: { computer: string; reason: string }[];
  }>;
  terminateInactiveComputers: () => Promise<{ stopped: string[] } | null>;
  pushNetworkPolicies: () => Promise<void>;
  policyForBot: (botId: string) => Promise<EgressPolicy>;
  /**
   * Whose network policy a Bot's computer is under: its owner, as a member with their groups, and
   * whether their "Cloud network access" capability is on. The lookup `policyForBot` makes, for a
   * replay of a candidate policy (admin/network-replay.ts). Undefined until the controls have read
   * their settings.
   */
  networkMemberFor: (
    botId: string,
  ) => Promise<{ member: Member; cloudNetwork: boolean } | undefined>;
  offboard: (userId: string, by: string) => Promise<void>;
  stop: () => Promise<void>;
};

let installed: EnterpriseControls | undefined;

/** The running controls, or undefined in a test or a script that never installed them. */
export function enterpriseControls(): EnterpriseControls | undefined {
  return installed;
}

function refusal(matched: string, reason: string): PolicyDecision {
  return {
    allowed: false,
    mode: "enforce",
    matched,
    source: "deny",
    forward: false,
    reason,
  };
}

const COMPUTER_INTENTS = new Set([
  "read_file",
  "write_file",
  "list_files",
  "download_file",
  "run_command",
]);

function memberFrom(snapshot: Snapshot, userId: string): Member {
  return {
    role: snapshot.admins.has(userId) ? "admin" : "user",
    groups: snapshot.groupsByUser.get(userId) ?? [],
  };
}

/**
 * The overlay the computer boundary asks first. Exported for tests.
 */
export function decideFromSnapshot(
  snapshot: Snapshot | undefined,
  context: PolicyContext,
): PolicyDecision | null {
  // The first refusal, and nothing past it is worked out: a generator stops where this stops.
  for (const check of enterpriseChecks(snapshot, context))
    if (check.refusal) return check.refusal;
  return null;
}

/** The snapshot the computer boundary answers from, for a reader outside this module. */
export type EnterpriseSnapshot = Snapshot;

/** The snapshot as {@link installEnterpriseControls} reads it, for a reader that needs one now. */
export const loadEnterpriseSnapshot = (store: EnterpriseStore) =>
  loadSnapshot(store);

/**
 * One switch the overlay looked at, what it found, and the refusal it makes, if any. In the order the
 * overlay looks at them, which is the order {@link decideFromSnapshot} refuses in.
 */
export type EnterpriseCheck =
  | { control: "unavailable"; refusal: PolicyDecision }
  | {
      control: "app_allowlist";
      server: string;
      enabled: boolean;
      /** Built in and always on (Routines), which the list never holds back. */
      builtIn: boolean;
      approved: boolean;
      refusal: PolicyDecision | null;
    }
  | {
      control: "capability";
      capability: Capability;
      answer: CapabilityAnswer;
      refusal: PolicyDecision | null;
    }
  | {
      control: "network";
      host: string;
      port: number;
      policy: EgressPolicy & { from: string };
      /** Null when only the computer can decide: an IP-range rule needs the resolved address. */
      decision: { allowed: boolean; reason: string } | null;
      refusal: PolicyDecision | null;
    };

/**
 * Every switch the overlay asks about one action, each with what it found.
 *
 * The overlay itself ({@link decideFromSnapshot}) stops at the first refusal. "What would happen if…"
 * (`what-if-check.ts`) reads all of them, so an admin sees every switch's answer and which one decides.
 */
export function* enterpriseChecks(
  snapshot: Snapshot | undefined,
  context: PolicyContext,
): Generator<EnterpriseCheck> {
  if (!snapshot) {
    yield {
      control: "unavailable",
      refusal: refusal(
        "enterprise:unavailable",
        "This deployment's enterprise controls have not loaded yet, so the action was refused.",
      ),
    };
    return;
  }
  const member = memberFrom(snapshot, context.actor.id);
  const needed: Capability[] = ["useBots"];

  if (context.mcp?.server) {
    const allowlist = snapshot.settings.mcpAllowlist;
    /*
     * Routines is OpenBot's own, built in and always on for every Bot (plugins/personal-defaults.ts),
     * not an outside server for the allowlist to approve. Holding it to the list would leave every
     * Bot offered tools refused on every call, which nobody could remove.
     */
    const builtIn = isAlwaysOn(context.mcp.server);
    const approved = allowlist.servers.includes(context.mcp.server);
    yield {
      control: "app_allowlist",
      server: context.mcp.server,
      enabled: allowlist.enabled,
      builtIn,
      approved,
      refusal:
        allowlist.enabled && !builtIn && !approved
          ? refusal(
              "mcp_allowlist",
              `The MCP server "${context.mcp.server}" is not on this deployment's approved list, so ${context.mcp.tool} was not called.`,
            )
          : null,
    };
  } else if (context.tool.name.startsWith("computer_")) {
    if (context.intent && COMPUTER_INTENTS.has(context.intent)) {
      needed.push("cloudComputer");
    } else {
      needed.push("cloudBrowser");
    }
    if (context.intent === "navigate") needed.push("cloudNetwork");
  }

  for (const capability of needed) {
    const answer = resolveCapability(snapshot.rows, member, capability);
    yield {
      control: "capability",
      capability,
      answer,
      refusal: answer.allowed
        ? null
        : refusal(`capability:${capability}`, capabilityRefusal(capability)),
    };
  }

  /*
   * A navigation is checked against the network policy here as well as on the computer, so the
   * refusal is a sentence in the conversation rather than a browser error page. Only where it can be
   * decided without DNS: an IP-range rule needs the resolved address, which the computer's filter has
   * and this server does not.
   */
  const destination =
    context.intent === "navigate" && context.page.host
      ? destinationOf(context.page.url)
      : null;
  if (destination) {
    const policy = effectiveNetworkPolicy(snapshot.network, member, true);
    const hasRanges = policy.rules.some((rule) => rule.type === "cidr");
    const decision =
      !hasRanges || /^[\d.:[\]]+$/.test(destination.host)
        ? egressDecision(policy, destination.host, destination.port)
        : null;
    yield {
      control: "network",
      host: destination.host,
      port: destination.port,
      policy,
      decision,
      refusal:
        decision && !decision.allowed
          ? refusal(
              `network:${policy.from}`,
              policy.from === "none" &&
                refusedOnlyByTheList(destination.host, destination.port)
                ? notOnDeploymentAllowlist(destination.host)
                : `${decision.reason} An admin can add it.`,
            )
          : null,
    };
  }
}

/**
 * Escouade (#176) : vrai quand seule la liste refuse ce site, et qu'un administrateur peut donc
 * l'ajouter. Une adresse de métadonnées du nuage est refusée sous toute politique : son refus garde
 * sa raison, et ne renvoie pas vers un écran qui ne l'ouvrirait pas.
 */
export function refusedOnlyByTheList(host: string, port: number): boolean {
  return egressDecision({ mode: "allow_all", rules: [] }, host, port).allowed;
}

/**
 * The host and port a navigation opens, as the egress matcher wants them: apart.
 *
 * Not `page.host`. That is `URL.host`, which carries the port whenever it is not the scheme's
 * default (`erp.internal:8080`), because a boundary rule written as `page.host == "..."` matches
 * against it. Handed to the matcher as the host, it was compared with the domain rules as
 * `erp.internal:8080` and matched none of them, so every allowed destination on a non-default port
 * was refused here, before the computer's filter, which reads the host and port apart, was asked.
 */
export function destinationOf(
  url: string,
): { host: string; port: number } | null {
  try {
    const parsed = new URL(url);
    if (!parsed.hostname) return null;
    return {
      host: parsed.hostname,
      port: Number(parsed.port || (parsed.protocol === "http:" ? 80 : 443)),
    };
  } catch {
    return null;
  }
}

async function loadSnapshot(store: EnterpriseStore): Promise<Snapshot> {
  /*
   * One after another, not Promise.all. Concurrent statements on one Bun SQL connection were seen to
   * swap prepared-statement result shapes ("bind message has 7 result formats but query has 1
   * columns"), and a snapshot is four small reads.
   */
  const rows = await store.capabilityRows();
  const admins = await store.adminIds();
  const settings = await store.settings();
  const network = await store.networkPolicies();
  const groups = [
    ...new Set([
      ...rows
        .filter((row) => row.scopeKind === "group")
        .map((row) => row.scopeId),
      ...network
        .filter((row) => row.scopeKind === "group")
        .map((row) => row.scopeId),
    ]),
  ];
  const groupsByUser = await store.groupMembers(groups);
  return {
    rows,
    admins,
    groupsByUser,
    settings,
    network,
    loadedAt: new Date(),
  };
}

/** Is this an action-recording row, and what should it say? */
function commandOf(payload: Record<string, unknown>): string | undefined {
  const command = payload.command;
  return typeof command === "string" && command.trim() ? command : undefined;
}

/**
 * Escouade (#984) : la fin du retrait d'une personne par l'annuaire (SCIM), en deux moitiés qui se
 * font l'une sans l'autre : retirer ce qu'elle avait connecté, puis arrêter ses ordinateurs.
 *
 * L'échec de chacune va au journal du serveur sans la requête ni ses valeurs. Un échec de la base
 * pendant le retrait y mettait sinon la requête et l'identifiant d'un accès retiré, et pendant la
 * recherche de ses collègues IA celui de la personne.
 */
export async function retirerEtArreter(
  userId: string,
  moities: {
    retirer: () => Promise<unknown>;
    arreter: () => Promise<unknown>;
  },
): Promise<void> {
  await moities.retirer().catch((error) =>
    console.error(
      JSON.stringify({
        type: "offboard-retire-failed",
        userId,
        error: reasonWithoutStatement(error),
      }),
    ),
  );
  await moities.arreter().catch((error) =>
    console.error(
      JSON.stringify({
        type: "offboard-computers-failed",
        userId,
        error: reasonWithoutStatement(error),
      }),
    ),
  );
}

export async function installEnterpriseControls(
  deps: EnterpriseDeps,
): Promise<EnterpriseControls> {
  if (installed) return installed;
  const store = createEnterpriseStore(deps.database);
  const env = deps.env ?? process.env;
  let snapshot: Snapshot | undefined;

  const refresh = async () => {
    try {
      snapshot = await loadSnapshot(store);
      // Any Bot's network policy may have changed with what was just read, so the push on the way to
      // each action sends it again rather than trusting that its computer already holds it.
      deps.provider?.forgetPushedPolicies?.();
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "enterprise-controls-refresh-failed",
          note: snapshot
            ? "Still enforcing the last settings this server read."
            : "No settings have been read, so every capability-gated action is refused.",
          // Escouade (#984) : la raison, sans la requête ni ses valeurs.
          error: reasonWithoutStatement(error),
          cause:
            error instanceof Error && error.cause
              ? reasonWithoutStatement(error.cause)
              : undefined,
        }),
      );
    }
  };
  await refresh();
  setPolicyOverlay((context) => decideFromSnapshot(snapshot, context));

  const exporter = createOtelEventExporter(env);
  const removeTaps: (() => void)[] = [];
  if (exporter) removeTaps.push(addAuditTap((event) => exporter.emit(event)));

  /*
   * Action Recording: every shell command a Bot ran (or was refused), scrubbed, into its own table.
   * Read from the audit rows the computer gateway writes, so the recorded outcome is the one the
   * trail holds. A command on the person's own computer (`host/run_command`) is on the trail too,
   * and is recorded by `guardHostAccess` below with the outcome the desktop gave, so it is skipped
   * here and recorded once.
   */
  removeTaps.push(
    addAuditTap((event) => {
      if (!snapshot?.settings.actionRecording) return;
      if (!event.eventType.startsWith("computer.action_")) return;
      const command = commandOf(event.payload);
      if (!command) return;
      // The gateway names the tool `action`; `tool` is accepted for any other writer.
      const named = event.payload.action ?? event.payload.tool;
      if (typeof named === "string" && named.startsWith("host/")) return;
      const scrubbed = scrubCommand(command);
      const botId =
        typeof event.payload.bot === "string" ? event.payload.bot : null;
      const toolName =
        typeof named === "string" ? named : "computer_run_command";
      const actor =
        event.actorUserId ??
        (typeof event.payload.actor === "string" ? event.payload.actor : null);
      const outcome = event.eventType.replace("computer.action_", "");
      void store
        .recordAction({
          surface: "cloud",
          botId,
          actorUserId: actor,
          toolName,
          command: scrubbed,
          outcome,
        })
        .catch((error) =>
          console.error(
            JSON.stringify({
              type: "action-record-failed",
              error: reasonWithoutStatement(error),
            }),
          ),
        );
      exporter?.emit({
        eventType: "action.recorded",
        targetType: "computer",
        targetId: botId,
        actorUserId: event.actorUserId ?? null,
        initiatorKind: event.initiatorKind,
        initiatorId: event.initiatorId,
        payload: { bot: botId, tool: toolName, command: scrubbed, outcome },
        surface: "bot",
      });
    }),
  );

  const audit = (input: Parameters<typeof recordAuditEvent>[1]) =>
    recordAuditEvent(deps.auditStore, input).catch((error) =>
      console.error(
        JSON.stringify({
          type: "enterprise-audit-failed",
          eventType: input.eventType,
          error: reasonWithoutStatement(error),
        }),
      ),
    );

  const networkMemberFor: EnterpriseControls["networkMemberFor"] = async (
    botId,
  ) => {
    const current = snapshot;
    if (!current) return undefined;
    const [profile] = await deps.database
      .select({ owner: agentProfiles.ownerUserId })
      .from(agentProfiles)
      .where(eq(agentProfiles.agentId, botId))
      .limit(1);
    const member: Member = profile?.owner
      ? await store.member(profile.owner)
      : { role: "user", groups: [] };
    return {
      member,
      cloudNetwork: resolveCapability(current.rows, member, "cloudNetwork")
        .allowed,
    };
  };

  const policyForBot = async (botId: string): Promise<EgressPolicy> => {
    // A person's own browser has no Bot and no owner to read a policy for, and the organization's is for Bots.
    if (isPersonBrowserId(botId))
      return deps.personBrowserPolicy ?? { mode: "deny_all", rules: [] };
    const current = snapshot;
    const owner = await networkMemberFor(botId);
    if (!current || !owner) return { mode: "deny_all", rules: [] };
    const { from: _from, ...owners } = effectiveNetworkPolicy(
      current.network,
      owner.member,
      owner.cloudNetwork,
    );
    // Escouade (#112) : « tout autoriser » devient l'internet public, et le SearXNG du déploiement
    // est refusé sous toute politique. `SEARXNG_URL` est relue à chaque poussée.
    const policy = botEgressPolicy(owners, {
      allowPrivateHosts: deps.allowPrivateHosts === true,
      searchService: searxngEndpoint(env),
    });
    return deps.duringRecording ? deps.duringRecording(botId, policy) : policy;
  };

  // Tried again within seconds until it lands, quietly while a computer is likely still starting.
  const delivery = deliverEgressPolicies({
    push: () =>
      pushEgressPolicies({
        provider: deps.provider as ComputerProvider,
        token: deps.computerToken,
        policyForBot,
        ...(deps.webBotAuth ? { webBotAuth: deps.webBotAuth } : {}),
      }),
  });
  const pushNetworkPolicies = async () => {
    if (!deps.provider) return;
    return delivery.push();
  };

  const ownedBots = async (userId: string) =>
    (
      await deps.database
        .select({ agentId: agentProfiles.agentId })
        .from(agentProfiles)
        .where(eq(agentProfiles.ownerUserId, userId))
    ).map((row) => row.agentId);

  const terminateMemberComputers: EnterpriseControls["terminateMemberComputers"] =
    async (userId, by) => {
      const result = {
        stopped: [] as string[],
        failed: [] as { computer: string; reason: string }[],
      };
      if (!deps.provider) return result;
      /*
       * Their own computer, which every Bot they used runs on, and the computer of each Bot of theirs
       * that has one of its own. Asking about an isolated Bot that never had a computer is a stop of
       * nothing, which answers that nothing was running.
       */
      const keys: ComputerKey[] = [
        { kind: "person", personId: userId },
        ...(await ownedBots(userId)).map((botId) => ({
          kind: "bot" as const,
          botId,
        })),
      ];
      for (const key of keys) {
        const computer = computerKeyText(key);
        try {
          const { wasRunning } = await deps.provider.stop({ key });
          if (wasRunning) result.stopped.push(computer);
        } catch (error) {
          result.failed.push({
            computer,
            reason: error instanceof Error ? error.message : String(error),
          });
        }
      }
      await audit({
        eventType: "computer.terminated",
        targetType: "person",
        targetId: userId,
        ...(by.id ? { actorUserId: by.id } : {}),
        payload: {
          by: by.email,
          stopped: result.stopped,
          failed: result.failed,
          note: "Running Bots stopped; durable disks kept; each Bot gets a fresh computer next session.",
        },
      });
      return result;
    };

  /**
   * Stop every running computer nobody has used for `inactiveComputerDays`.
   *
   * One replica at a time, under a transaction-scoped advisory lock, so two servers do not both
   * write the audit row. Idleness is read from the audit trail (work/culler.ts), so nothing here
   * dials a computer to ask.
   */
  const terminateInactiveComputers = async () => {
    const days = snapshot?.settings.inactiveComputerDays ?? 30;
    if (!deps.provider || days <= 0) return null;
    /*
     * The lock is held on a connection of its own, so the work below (reads, stops, audit rows) uses
     * the pool normally. Holding it inside a pool transaction while writing through the pool is how
     * a small pool deadlocks.
     */
    const lockConnection = postgres(deps.databaseUrl, { max: 1 });
    try {
      const [lock] = await lockConnection<
        { held: boolean }[]
      >`select pg_try_advisory_lock(${INACTIVE_COMPUTERS_LOCK}) as held`;
      if (!lock?.held) return null;
      const tx = deps.database;
      const running = runningComputers(
        await (deps.provider as ComputerProvider).list(),
      );
      if (running.length === 0) return { stopped: [] };
      // By computer: a person's computer is in use while any Bot is.
      const used = await lastUsedByComputer(
        tx,
        running.map((computer) => computer.computer),
      );
      const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
      const stopped: string[] = [];
      for (const computer of running) {
        const since =
          used.get(computer.computer) ??
          (computer.startedAt ? new Date(computer.startedAt) : undefined);
        if (!since || since.getTime() > cutoff) continue;
        try {
          await (deps.provider as ComputerProvider).stop({ key: computer.key });
          stopped.push(computer.computer);
          await audit({
            eventType: "computer.terminated_inactive",
            targetType: "computer",
            targetId: computer.computer,
            initiator: DEPLOYMENT_INITIATOR,
            payload: {
              computer: computer.computer,
              ...(computer.key.kind === "bot"
                ? { bot: computer.key.botId }
                : {}),
              idleSince: since.toISOString(),
              inactiveDays: days,
            },
          });
        } catch (error) {
          console.warn(
            JSON.stringify({
              type: "inactive-computer-stop-failed",
              computer: computer.computer,
              error: reasonWithoutStatement(error),
            }),
          );
        }
      }
      await lockConnection`select pg_advisory_unlock(${INACTIVE_COMPUTERS_LOCK})`;
      return { stopped };
    } finally {
      await lockConnection.end({ timeout: 5 });
    }
  };

  // `deps.people` lu au moment du retrait, pas à l'installation.
  const offboard = (userId: string, by: string) =>
    retirerEtArreter(userId, {
      retirer: async () => deps.people?.retireOwned(userId, by),
      arreter: () => terminateMemberComputers(userId, { email: by }),
    });

  // Every server hears a change, including the one that made it.
  const connection = postgres(deps.databaseUrl, { max: 1 });
  const onChange = () => {
    void refresh().then(() => pushNetworkPolicies());
  };
  await connection
    .listen(ENTERPRISE_TOPIC, onChange, onChange)
    .catch((error) => {
      console.error(
        JSON.stringify({
          type: "enterprise-listen-failed",
          note: "Changes made on another server reach this one within a minute instead of at once.",
          error: reasonWithoutStatement(error),
        }),
      );
    });

  const timers = [
    setInterval(() => void refresh(), 60_000),
    setInterval(() => void pushNetworkPolicies(), 30_000),
    setInterval(() => {
      void terminateInactiveComputers().catch((error) =>
        console.error(
          JSON.stringify({
            type: "inactive-computer-sweep-failed",
            error: reasonWithoutStatement(error),
          }),
        ),
      );
      void store
        .purgeActions(
          new Date(
            Date.now() - ACTION_RECORD_RETENTION_DAYS * 24 * 60 * 60 * 1000,
          ),
        )
        .catch((error) =>
          console.error(
            JSON.stringify({
              type: "action-record-purge-failed",
              error: reasonWithoutStatement(error),
            }),
          ),
        );
    }, 60 * 60_000),
  ];
  for (const timer of timers) timer.unref?.();
  void pushNetworkPolicies();

  installed = {
    store,
    deps,
    exporter,
    snapshot: () => snapshot,
    refresh,
    capabilityFor: async (userId, capability) =>
      resolveCapability(
        await store.capabilityRows(),
        await store.member(userId),
        capability,
      ).allowed,
    capabilitiesFor: async (userId) =>
      resolveAllCapabilities(
        await store.capabilityRows(),
        await store.member(userId),
      ),
    terminateMemberComputers,
    terminateInactiveComputers,
    pushNetworkPolicies,
    policyForBot,
    networkMemberFor,
    offboard,
    stop: async () => {
      for (const timer of timers) clearInterval(timer);
      delivery.stop();
      for (const remove of removeTaps) remove();
      setPolicyOverlay(null);
      installed = undefined;
      await Promise.allSettled([connection.end(), exporter?.shutdown()]);
    },
  };
  return installed;
}

/** For the break-glass rule, which is decided before the controls may be installed. */
export function isBreakGlass(
  email: string,
  initialAdminEmails: readonly string[],
): boolean {
  return isConfiguredAdmin(email, initialAdminEmails);
}

/* ------------------------------ guarding stores in place ------------------------------ */

type DeliveryLike = {
  bind(
    input: {
      ownerUserId: string;
      transport: string;
      realm: string;
      identity: string;
      channelId?: string | null;
      agentId?: string | null;
    },
    inscrire?: Inscription<{ id: string }>,
    /** Escouade (#909) : le code de liaison que le lien dépense, sur sa transaction. */
    code?: { id: string; ownerUserId: string; refus: string },
  ): Promise<{ id: string }>;
  removeBinding(owner: string, id: string): Promise<void>;
};

/**
 * Refuse a Slack or Teams connection for somebody without "Add Bots to Slack and Teams", and put
 * every connection and disconnection on the trail. In place, so every holder of the store is covered.
 */
export function guardDeliveryStore<T extends DeliveryLike>(
  store: T,
  auditStore: AuditStore,
  refuse: (message: string) => Error,
): T {
  const bind = store.bind.bind(store);
  const removeBinding = store.removeBinding.bind(store);
  store.bind = (async (
    input: Parameters<T["bind"]>[0],
    _inscrire?: Parameters<T["bind"]>[1],
    code?: Parameters<T["bind"]>[2],
  ) => {
    const chat = input.transport === "slack" || input.transport === "teams";
    const controls = enterpriseControls();
    if (controls && chat) {
      let allowed = false;
      try {
        allowed = await controls.capabilityFor(input.ownerUserId, "slackTeams");
      } catch {
        allowed = false;
      }
      if (!allowed) throw refuse(capabilityRefusal("slackTeams"));
    }
    // Escouade (#549) : relier est un changement, écrit dans la transaction du lien.
    return bind(
      input,
      inscription<{ id: string }>(auditStore, (bound) => ({
        eventType: "delivery.linked",
        targetType: "delivery_binding",
        targetId: bound.id,
        actorUserId: input.ownerUserId,
        payload: {
          transport: input.transport,
          realm: input.realm,
          channelId: input.channelId ?? null,
          agentId: input.agentId ?? null,
          /*
           * Which chat account now speaks as the owner, for Slack and Teams only.
           *
           * A link code there is redeemed by whoever sends it, and that account then runs the Bot as
           * its owner and decides approvals as them. The row is filed under the owner, so without
           * this a binding somebody else redeemed reads as the owner connecting their own account,
           * and once the binding is removed nothing anywhere says which account it was. Recorded on
           * the link only: `delivery.unlinked` carries the same `targetId`, so the trail joins them.
           *
           * Not for SMS or push. There `identity` is a phone number or a device token, the trail is
           * readable by every administrator, and the code-in-a-shared-chat risk does not exist —
           * an SMS code proves possession of the phone it was sent to.
           */
          ...(chat ? { identity: input.identity } : {}),
        },
      })),
      code,
    );
  }) as T["bind"];
  // Escouade (#549) : retirer un lien est un geste d'arrêt, fait même quand le registre est en panne.
  store.removeBinding = (async (owner: string, id: string) => {
    await removeBinding(owner, id);
    await auMieux(auditStore, "delivery-audit-write-failed", {
      eventType: "delivery.unlinked",
      targetType: "delivery_binding",
      targetId: id,
      actorUserId: owner,
      payload: {},
    });
  }) as T["removeBinding"];
  return store;
}

type HostAccessLike = {
  requestFolderGrant(input: {
    actorId: string;
    botId: string;
    botName: string;
    writable?: boolean;
  }): Promise<unknown>;
  callHost(
    input: {
      actorId: string;
      botId: string;
      kind: string;
      command?: string;
    },
    hooks?: { onDispatch?: () => Promise<void> },
  ): Promise<unknown>;
};

/** Refuse the member's own machine to somebody without "Local computer access", and record commands. */
export function guardHostAccess<T extends HostAccessLike>(
  broker: T,
  refuse: (message: string) => Error,
): T {
  const requestFolderGrant = broker.requestFolderGrant.bind(broker);
  const callHost = broker.callHost.bind(broker);
  const allowed = async (actorId: string) => {
    const controls = enterpriseControls();
    if (!controls) return true;
    try {
      return (
        (await controls.capabilityFor(actorId, "useBots")) &&
        (await controls.capabilityFor(actorId, "localComputer"))
      );
    } catch {
      return false;
    }
  };
  broker.requestFolderGrant = (async (
    input: Parameters<T["requestFolderGrant"]>[0],
  ) => {
    if (!(await allowed(input.actorId)))
      throw refuse(capabilityRefusal("localComputer"));
    return requestFolderGrant(input);
  }) as T["requestFolderGrant"];
  broker.callHost = (async (
    input: Parameters<T["callHost"]>[0],
    hooks?: Parameters<T["callHost"]>[1],
  ) => {
    if (!(await allowed(input.actorId)))
      throw refuse(capabilityRefusal("localComputer"));
    const controls = enterpriseControls();
    const record = (outcome: string) => {
      if (input.kind !== "run_command" || !input.command) return;
      if (!controls?.snapshot()?.settings.actionRecording) return;
      void controls.store
        .recordAction({
          surface: "local",
          botId: input.botId,
          actorUserId: input.actorId,
          toolName: "host/run_command",
          command: scrubCommand(input.command),
          outcome,
        })
        .catch(() => undefined);
    };
    try {
      const result = await callHost(input, hooks);
      record("allowed");
      return result;
    } catch (error) {
      record("failed");
      throw error;
    }
  }) as T["callHost"];
  return broker;
}

type RoutineLike = {
  create(
    input: {
      ownerUserId: string;
      agentId?: string;
      channelId?: string;
      cron?: string;
      timezone?: string;
    },
    inscrire?: Inscription<{ id: string }>,
  ): Promise<{ id: string }>;
  update(
    ownerUserId: string,
    id: string,
    patch: object,
    inscrire?: Inscription<{ id: string }>,
  ): Promise<unknown>;
  remove(ownerUserId: string, id: string): Promise<void>;
  setEnabled(
    ownerUserId: string,
    id: string,
    enabled: boolean,
    inscrire?: Inscription<{ id: string }>,
  ): Promise<void>;
  deplacer?(
    input: {
      ownerUserId: string;
      agentId: string;
      id: string;
      from: string;
      runId: string;
    },
    inscrire?: Inscription<{ id: string; to: string }>,
  ): Promise<unknown>;
};

/**
 * Put every routine change on the trail, whoever made it: the screen, or a Bot through its tools.
 * In place, so the tool registry that already holds this store is covered too.
 *
 * Escouade (#549) : créer, modifier et réactiver une routine sont des changements, écrits dans leur
 * transaction ; un refus du registre les défait. Supprimer et désactiver une routine sont des gestes
 * d'arrêt, faits même quand le registre est en panne (`routine-audit-write-failed` au journal),
 * y compris quand la désactivation arrive dans une modification (`enabled: false`, l'outil
 * `update_routine`) : elle se fait d'abord, au mieux, et le reste de la modification suit, en strict.
 */
export function auditRoutineStore<T extends RoutineLike>(
  store: T,
  auditStore: AuditStore,
): T {
  const create = store.create.bind(store);
  const update = store.update.bind(store);
  const remove = store.remove.bind(store);
  const setEnabled = store.setEnabled.bind(store);
  const stop = (input: Parameters<typeof recordAuditEvent>[1]) =>
    auMieux(auditStore, "routine-audit-write-failed", input);

  store.create = (async (input: Parameters<T["create"]>[0]) =>
    create(
      input,
      inscription<{ id: string }>(auditStore, (routine) => ({
        eventType: "routine.created",
        targetType: "routine",
        targetId: routine.id,
        actorUserId: input.ownerUserId,
        payload: {
          agentId: input.agentId ?? null,
          channelId: input.channelId ?? null,
          cron: input.cron ?? null,
          timezone: input.timezone ?? null,
        },
      })),
    )) as T["create"];
  const modifier = (ownerUserId: string, id: string, changes: object) =>
    update(
      ownerUserId,
      id,
      changes,
      inscription(auditStore, () => ({
        eventType: "routine.updated",
        targetType: "routine",
        targetId: id,
        actorUserId: ownerUserId,
        payload: { changed: Object.keys(changes) },
      })),
    );
  store.update = (async (ownerUserId: string, id: string, changes: object) => {
    const patch: Record<string, unknown> =
      changes && typeof changes === "object" ? { ...changes } : {};
    if (patch.enabled !== false) return modifier(ownerUserId, id, patch);
    /*
     * Désactiver est un geste d'arrêt, même au milieu d'une modification : fait d'abord, sans
     * attendre le registre, sa ligne écrite après lui au mieux. Le reste du patch est un changement,
     * qui suit en strict ; s'il est refusé faute de trace, la routine reste désactivée.
     */
    const { enabled: _desactiver, ...reste } = patch;
    const desactivee = await update(ownerUserId, id, { enabled: false });
    await stop({
      eventType: "routine.enabled_changed",
      targetType: "routine",
      targetId: id,
      actorUserId: ownerUserId,
      payload: { enabled: false },
    });
    if (Object.keys(reste).length === 0) return desactivee;
    try {
      return await modifier(ownerUserId, id, reste);
    } catch (error) {
      // La réponse dit ce qui est fait : la routine est désactivée, seul le reste ne l'est pas.
      if (error instanceof TraceRefuseeError)
        throw new ResteRefuseError(
          "The routine is switched off, as asked.",
          error,
        );
      throw error;
    }
  }) as T["update"];
  // Escouade (#1861) : faite par le serveur, pas par la personne ; la ligne le dit.
  const deplacer = store.deplacer?.bind(store);
  if (deplacer)
    store.deplacer = (async (
      input: Parameters<NonNullable<RoutineLike["deplacer"]>>[0],
    ) =>
      deplacer(
        input,
        inscription(auditStore, ({ id, to }) => ({
          eventType: "routine.updated",
          targetType: "routine",
          targetId: id,
          actorUserId: input.ownerUserId,
          payload: {
            changed: ["channelId"],
            cause: "group",
            from: input.from,
            to,
          },
        })),
      )) as T["deplacer"];
  store.remove = (async (ownerUserId: string, id: string) => {
    await remove(ownerUserId, id);
    await stop({
      eventType: "routine.deleted",
      targetType: "routine",
      targetId: id,
      actorUserId: ownerUserId,
      payload: {},
    });
  }) as T["remove"];
  store.setEnabled = (async (
    ownerUserId: string,
    id: string,
    enabled: boolean,
  ) => {
    const event = {
      eventType: "routine.enabled_changed",
      targetType: "routine",
      targetId: id,
      actorUserId: ownerUserId,
      payload: { enabled },
    } as const;
    // Réactiver relance un travail : un changement, dans sa transaction.
    if (enabled) {
      await setEnabled(
        ownerUserId,
        id,
        true,
        inscription(auditStore, () => event),
      );
      return;
    }
    // Désactiver est un geste d'arrêt.
    await setEnabled(ownerUserId, id, false);
    await stop(event);
  }) as T["setEnabled"];
  return store;
}

/* ------------------------------ headless turns ------------------------------ */

/**
 * `provider/model` a built-in run in this thread answers on: the person's pick for the
 * conversation, or the deployment's own. Same spelling as `builtInModel`.
 */
export async function builtInModelFor(
  deps: Pick<EnterpriseDeps, "builtInModel" | "pickedModel">,
  actorId: string,
  threadId: string | null,
): Promise<string | undefined> {
  const deployment = deps.builtInModel;
  if (!deployment || !threadId) return deployment;
  const picked = await deps.pickedModel?.(actorId, threadId);
  return picked ? `${deployment.split("/")[0]}/${picked}` : deployment;
}

/**
 * One usage row for a headless turn, as the gate writes one for each browser run (`gate.ts`): the
 * configured model for a built-in Bot, `unknown` for a remote one, which chooses its own and is not
 * watched on a turn with no browser.
 *
 * Without it a turn nobody started from the browser served a model and left no row, so an admin
 * reading usage never saw what background turns cost. Escouade (#308) : `serverTurnAdmission` calls
 * it for every headless turn it admits, last, once nothing can refuse the turn any more, so a turn the
 * allowlist refused keeps the one refused row `headlessTurnRefusal` wrote for it. A turn is counted
 * from its admission, whether it then reaches the model or not. A failed write is logged and never
 * fails the turn, as the gate's is.
 *
 * Escouade (#308) : a remote Bot's turn counted off the list (the list is on, and its model unknown)
 * is also written to the audit log (`model.refused`), as the gate writes a browser run's: the entry
 * first, then the row. It names the turn's chain, which the admission has just opened or kept.
 */
export async function recordHeadlessUsage(input: {
  ownerUserId: string;
  agentId: string;
  /** Absent for a hop that runs in a scratch thread minted after its admission. */
  threadId?: string;
  runId: string;
  /** Escouade (#83) : la chaîne du tour, que l'entrée au registre nomme. */
  chaine?: string;
}): Promise<void> {
  const controls = installed;
  if (!controls) return;
  try {
    const [row] = await controls.deps.database
      .select({ type: agents.type })
      .from(agents)
      .where(eq(agents.id, input.agentId))
      .limit(1);
    const model =
      row?.type === "built_in"
        ? await builtInModelFor(
            controls.deps,
            input.ownerUserId,
            input.threadId ?? null,
          )
        : undefined;
    // A model nobody named is allowed only while there is no list, as the gate records it.
    const listed = controls.snapshot()?.settings.modelAllowlist?.enabled;
    const allowed = model !== undefined || !listed;
    if (!allowed)
      await recordAuditEvent(controls.deps.auditStore, {
        eventType: "model.refused",
        targetType: "agent",
        targetId: input.agentId,
        actorUserId: input.ownerUserId,
        payload: {
          model: `remote:${input.agentId}`,
          source: "unknown",
          headless: true,
          note: "A remote Bot chooses its own model; nothing reads it on a turn with no browser, so this turn was counted off the allowlist when it was admitted.",
          ...(input.chaine ? { chaine: input.chaine } : {}),
        },
      }).catch(() => undefined);
    await controls.store.recordModelUsage({
      userId: input.ownerUserId,
      agentId: input.agentId,
      threadId: input.threadId ?? null,
      runId: input.runId,
      model: model ?? `remote:${input.agentId}`,
      source: model ? "configured" : "unknown",
      allowed,
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "model-usage-write-failed",
        error: reasonWithoutStatement(error),
      }),
    );
  }
}

/**
 * Whether a turn nobody started from the browser may run, and the sentence to refuse it with.
 *
 * The HTTP gate (`gate.ts`) applies "Use Bots" and the model allowlist to a browser run. Routines,
 * Run now, responsibilities, follow-ups, group turns, delivery conversations and Slack, Teams and
 * SMS messages never cross it: they run through the shared headless turn runner, which asks here.
 * The allowlist is decided the way the gate decides it before a run: a built-in Bot runs on the
 * conversation's picked model or the deployment's default, and one off the list is refused here. A
 * remote Bot chooses its own model, which nothing knows before its turn: it is never refused for it.
 * On a turn with no browser nobody reads its stream either, so its model is never known: once
 * admitted, its turn leaves a usage row at an unknown model (`recordHeadlessUsage`). Fails closed
 * when the controls cannot be read.
 *
 * Escouade (#308) : the refused row names the turn's run when the admission was handed one, as the
 * row of an admitted turn does, and the audit entry names the turn's chain when it was handed one.
 * The check before an approved action is carried out (`approvals/resume-sweep.ts`) hands no run, and,
 * since #352, the chain kept with the request when it has one.
 */
export async function headlessTurnRefusal(input: {
  ownerUserId: string;
  agentId: string;
  threadId?: string;
  runId?: string;
  /**
   * Escouade (#83) : la chaîne du tour, que l'admission a ouverte ou gardée avant ce contrôle, ou
   * (#352) celle que la demande de validation a gardée, pour le contrôle qui précède l'action validée.
   */
  chaine?: string;
}): Promise<string | null> {
  const controls = installed;
  if (!controls) return null;
  try {
    if (!(await controls.capabilityFor(input.ownerUserId, "useBots")))
      return capabilityRefusal("useBots");
    const allowlist = controls.snapshot()?.settings.modelAllowlist;
    if (!allowlist?.enabled) return null;
    const [row] = await controls.deps.database
      .select({ type: agents.type })
      .from(agents)
      .where(eq(agents.id, input.agentId))
      .limit(1);
    const model =
      row?.type === "built_in"
        ? await builtInModelFor(
            controls.deps,
            input.ownerUserId,
            input.threadId ?? null,
          )
        : undefined;
    if (!model || allowlist.models.includes(model)) return null;
    await controls.store
      .recordModelUsage({
        userId: input.ownerUserId,
        agentId: input.agentId,
        threadId: input.threadId ?? null,
        runId: input.runId ?? null,
        model,
        source: "configured",
        allowed: false,
      })
      .catch(() => undefined);
    await recordAuditEvent(controls.deps.auditStore, {
      eventType: "model.refused",
      targetType: "agent",
      targetId: input.agentId,
      actorUserId: input.ownerUserId,
      payload: {
        model,
        source: "configured",
        headless: true,
        ...(input.chaine ? { chaine: input.chaine } : {}),
      },
    }).catch(() => undefined);
    return `This Bot uses ${model}, which isn't an allowed model. Ask an admin to allow it.`;
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "headless-capability-check-failed",
        agentId: input.agentId,
        error: reasonWithoutStatement(error),
      }),
    );
    return "This deployment's enterprise controls could not be checked, so the Bot did not run.";
  }
}

/* ------------------------------ check-ins ------------------------------ */

/**
 * The admin's say over check-ins, as the proactive engine asks it before any model call
 * (`proactive/engine.ts`): the "Check-ins" switch for this person, and how many check-ins a Bot may
 * run for one person in a day.
 *
 * Both read fresh, never from the snapshot, as every asynchronous check here does: a switch an admin
 * flipped a second ago stops the next check-in on every replica. Without the controls installed (a
 * script, a test that never installs them) the defaults stand, which is check-ins on and 24 a day.
 * A switch that can't be read refuses, as every other one does, and says so in the log: a check-in
 * then is skipped, never run unchecked.
 */
export const proactiveAdmin: ProactiveAdmin = {
  async proactiveAllowed(ownerUserId) {
    const controls = installed;
    if (!controls) return DEFAULT_CAPABILITIES.proactive;
    return controls
      .capabilityFor(ownerUserId, "proactive")
      .catch((error: unknown) => {
        console.warn(
          JSON.stringify({
            type: "proactive-capability-read-failed",
            userId: ownerUserId,
            error: reasonWithoutStatement(error),
          }),
        );
        return false;
      });
  },
  /*
   * One number for every Bot: the cap is per Bot, so a person with five Bots gets five Bots' worth,
   * and the admin sets how many each may use.
   */
  async proactiveDailyRuns(_agentId) {
    const controls = installed;
    if (!controls) return DEFAULT_ENTERPRISE_SETTINGS.proactiveDailyRuns;
    return controls.store
      .settings()
      .then((settings) => settings.proactiveDailyRuns)
      .catch((error: unknown) => {
        console.warn(
          JSON.stringify({
            type: "proactive-daily-runs-read-failed",
            error: reasonWithoutStatement(error),
          }),
        );
        return 0;
      });
  },
};
