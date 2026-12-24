import { randomUUID } from "node:crypto";
import { workOwner } from "@openbot/shared/work-owner";
import { eq, inArray } from "drizzle-orm";
import type { AbstractAgent } from "@ag-ui/client";
import {
  type AuditInitiator,
  type AuditStore,
  handoffInitiator,
} from "../audit";
import type { RetraitDuTour } from "../channels/file-d-attente";
import type { GroupConversations } from "../channels/group";
import type { ChannelStore } from "../channels/routes";
import type { ThreadIdentity } from "../channels/thread-identity";
import type { DeploymentConfig } from "../config";
import type { mountCopilotRuntime } from "../copilot";
import type { Database } from "../db/client";
import {
  agentProfiles,
  agents,
  channels,
  groupBotThreads,
  channelThreads,
} from "../db/schema";
import type { EcartDeLaPersonne } from "../people/ecart";
import type { ProductTelemetry } from "../telemetry/product";
import { productHandoffInput } from "../telemetry/product-boundaries";
import { repeatAfterEach } from "../work/loop";
import {
  createWorkQueue,
  startWorkOfferedListener,
  type WorkOfferedListener,
} from "../work/queue";
import { HANDOFF_KIND } from "./handoff";
import { createHandoffDelivery } from "./handoff-delivery";
import { createHandoffRunner, type HandoffWork } from "./handoff-runner";
import { signHandoffDeliveryRun } from "./handoff-signing";
import type { AgentActor } from "./profile-types";
import { serverTurnAdmission } from "./turn-admission";

/**
 * Le collègue IA sollicité par un relais, construit pour la personne, AVEC SON RÔLE.
 *
 * La file a résolu ce rôle pour décider que le relais était permis ; une livraison qui la
 * reconstruirait comme un simple utilisateur ne trouverait pas le collègue que la file venait
 * d'accepter, et la personne apprendrait qu'il n'a jamais répondu.
 *
 * Escouade (#82) : sorti de `startHandoffDelivery` pour que le passage de l'échéance soit testé.
 */
export function constructeurDuRelais(deps: {
  actorFor: (actorId: string) => Promise<AgentActor>;
  agentFor: (input: {
    actor: AgentActor;
    botId: string;
    initiator?: AuditInitiator;
    echeance?: number;
  }) => Promise<AbstractAgent | null>;
}) {
  return async ({
    actorId,
    botId,
    fromBotId,
    initiator,
    echeance,
  }: {
    actorId: string;
    botId: string;
    fromBotId: string;
    initiator?: AuditInitiator;
    echeance?: number;
  }): Promise<AbstractAgent | null> => {
    const actor = await deps.actorFor(actorId).catch(() => null);
    if (!actor) {
      throw new Error(
        "who this is for could not be confirmed, so the Bot was not run",
      );
    }
    return deps.agentFor({
      actor,
      botId,
      initiator: handoffInitiator(fromBotId, initiator),
      ...(echeance ? { echeance } : {}),
    });
  };
}

/**
 * Why a hop waiting on its busy conversation has nowhere left to go, read from this deployment's
 * own rows, or null while it does.
 *
 * Only a hop that answers in a conversation (`answerIn`) waits on one. Gone means positively gone:
 * the Bot that would speak was deleted, or the conversation the thread belongs to was. A thread this
 * cannot place is waited for, since a lock nobody renews lapses on its own within two minutes.
 */
export function answerGoneFrom(database: Database) {
  return async (work: HandoffWork): Promise<string | null> => {
    const threadId = work.answerIn;
    if (!threadId) return null;
    const [bot] = await database
      .select({ deletedAt: agentProfiles.deletedAt })
      .from(agentProfiles)
      .where(eq(agentProfiles.agentId, work.toBotId))
      .limit(1);
    if (bot?.deletedAt) return "the Bot it was to speak as was deleted";
    const [direct] = await database
      .select({ deletedAt: channels.deletedAt })
      .from(channelThreads)
      .innerJoin(channels, eq(channels.id, channelThreads.channelId))
      .where(eq(channelThreads.threadId, threadId))
      .limit(1);
    const [group] = direct
      ? []
      : await database
          .select({ deletedAt: channels.deletedAt })
          .from(groupBotThreads)
          .innerJoin(channels, eq(channels.id, groupBotThreads.channelId))
          .where(eq(groupBotThreads.threadId, threadId))
          .limit(1);
    if ((direct ?? group)?.deletedAt)
      return "the conversation it was going to was deleted";
    return null;
  };
}

/**
 * The display names of these Bots, by id, read from this deployment's own rows. A Bot that is gone
 * is left out, and the caller says "another Bot" for it.
 */
export function botNamesFrom(database: Database) {
  return async (
    botIds: readonly string[],
  ): Promise<ReadonlyMap<string, string>> =>
    new Map(
      (
        await database
          .select({ id: agents.id, name: agents.name })
          .from(agents)
          .where(inArray(agents.id, [...botIds]))
      ).map((row) => [row.id, row.name]),
    );
}

/**
 * Le point « au travail » de la conversation qui a demandé un relais, le temps de l'aller. Escouade
 * (#743) : l'aller tourne dans un autre fil et ne tient pas cette conversation. S'il finit, ou s'il est
 * refusé, pendant qu'un autre tour y tourne, il se retire sans éteindre le point de cet autre tour.
 */
export function signalDuRelais(deps: {
  channelStore: Pick<ChannelStore, "signalBusy">;
  retirerLeTour: RetraitDuTour;
  running: (threadId: string) => boolean;
}) {
  return ({ threadId, busy }: { threadId: string; busy: boolean }) => {
    const turn = `relais-aller:${threadId}`;
    return !busy && deps.running(threadId)
      ? deps.retirerLeTour(threadId, turn)
      : deps.channelStore.signalBusy(threadId, busy, turn);
  };
}

/**
 * Handing work between Bots, started on this replica: the runner that claims hops, the delivery
 * that runs the addressed Bot, and the loop and queue wake-up that drive them.
 *
 * Moved out of index.ts verbatim. Returns the queue's wake-up listener, which index.ts holds so its
 * shutdown can give the connection back. Called only where handing work between Bots is on.
 */
export async function startHandoffDelivery(deps: {
  ecart: EcartDeLaPersonne;
  productTelemetry?: ProductTelemetry;
  config: DeploymentConfig;
  database: Database;
  bootAuditStore: AuditStore;
  actorFor: (ownerUserId: string) => Promise<AgentActor>;
  copilotRuntime: ReturnType<typeof mountCopilotRuntime>;
  threadIdentity: ThreadIdentity;
  groupConversations: GroupConversations;
  channelStore: ChannelStore;
  retirerLeTour: RetraitDuTour;
  /** Escouade (#743) : un tour tient cette conversation sur ce serveur. */
  running: (threadId: string) => boolean;
}): Promise<WorkOfferedListener> {
  const {
    config,
    database,
    bootAuditStore,
    actorFor,
    copilotRuntime,
    threadIdentity,
    groupConversations,
    channelStore,
  } = deps;
  const productTelemetry = deps.productTelemetry;
  const runner = createHandoffRunner({
    ecart: deps.ecart,
    queue: createWorkQueue(database),
    owner: workOwner("handoff"),
    auditStore: bootAuditStore,
    /*
     * The signed statement of the run the addressed Bot is about to start, carrying how deep the
     * chain has gone. Minted here, where the key lives, and one deeper than the run that asked.
     */
    sign: (work, claim) =>
      signHandoffDeliveryRun(work, config.keyEncryptionKey, undefined, claim),
    // The asking conversation, told what it is waiting on once the queue has moved for a hop.
    onSettled: (work) => channelStore.signalWork(work.threadId),
    answerGone: answerGoneFrom(database),
    delivery: createHandoffDelivery({
      ecart: deps.ecart,
      ...(productTelemetry
        ? {
            prepareRunInput: (input, work) =>
              productHandoffInput(
                productTelemetry,
                input,
                work.actorId,
                work.runId,
              ),
            onKnownStop: productTelemetry.stopKnown,
          }
        : {}),
      admission: serverTurnAdmission,
      /*
       * Built as the person, WITH THEIR ROLE. The desk resolved it to decide the hop was allowed; a
       * delivery that then rebuilt them as an ordinary user could not find the Bot the desk had just
       * agreed to, and the person was told it never answered.
       */
      agentFor: constructeurDuRelais({
        actorFor,
        agentFor: (input) => copilotRuntime.agentFor(input),
      }),
      history: copilotRuntime.history,
      lock: copilotRuntime.threadLock,
      /*
       * A scratch thread of the addressed Bot's own, one per hop.
       *
       * An Intelligence thread has exactly one agent, so a second Bot cannot answer inside the first
       * Bot's conversation however it asks. Its turn runs here instead, unmapped to any channel, and
       * what it said comes back to the conversation that asked through the relay, written there
       * word for word as its own message. Minted with the deployment's own identity, like every
       * thread this deployment starts.
       */
      mintThreadId: () => threadIdentity.mint(),
      /*
       * The roster, told that a relayed answer landed. The delivery knows only the thread it ran
       * in; this resolves which channel shows that thread — a scratch thread maps to nothing and
       * announces nowhere, which is the point of a scratch thread.
       */
      announce: async (input) => {
        const [mapped] = await database
          .select({ channelId: channelThreads.channelId })
          .from(channelThreads)
          .where(eq(channelThreads.threadId, input.threadId))
          .limit(1);
        // A Bot's group thread maps to no channel; its answer goes to the shared transcript, marked
        // as the answering Bot's rather than the thread's own.
        if (!mapped) {
          await groupConversations.announceHandoff({
            threadId: input.threadId,
            actorId: input.actorId,
            agentId: input.answeredBy ?? input.agentId,
            text: input.text,
          });
          return;
        }
        const actor = await actorFor(input.actorId).catch(() => null);
        if (!actor) return;
        await channelStore.recordActivity(actor, mapped.channelId, {
          text: input.text,
          agentId: input.agentId,
          at: new Date(),
        });
      },
      // The asking conversation shown as working while a hop runs in it. Keyed by thread, resolved
      // to its channel by the store; a scratch thread maps to none and signals nowhere.
      // Escouade (#427) : un tour par fil qui demande, pour la file des messages de ce fil.
      setBusy: signalDuRelais(deps),
      // Who answered, for another Bot's answer in the conversation a forward hop quotes.
      botNames: botNamesFrom(database),
      newRunId: () => randomUUID(),
      // The runner the runtime itself uses (see `serverRunner` in copilot.ts): the platform's, with
      // the runtime's own address and token, or the local durable runner in postgres mode.
      runner: copilotRuntime.serverRunner() as never,
    }),
  });

  const sweep = async () => {
    try {
      const report = await runner.sweep();
      if (report.delivered.length > 0 || report.skipped.length > 0) {
        console.info(JSON.stringify({ type: "bot-handoff", ...report }));
      }
    } catch (error) {
      // A sweep that failed must not take the loop with it: the next one may find the database back.
      console.warn(
        "[handoff] a sweep could not run:",
        error instanceof Error ? error.message : error,
      );
    }
  };

  /*
   * ONE SWEEP AT A TIME ON THIS REPLICA, from both callers below. A sweep poked while one is
   * running is remembered rather than started, and runs once the current one ends — a wake-up
   * that arrived mid-sweep may be for a hop the running sweep's claim already missed.
   */
  let sweeping = false;
  let sweepAgain = false;
  const kick = async () => {
    if (sweeping) {
      sweepAgain = true;
      return;
    }
    sweeping = true;
    try {
      do {
        sweepAgain = false;
        await sweep();
      } while (sweepAgain);
    } finally {
      sweeping = false;
    }
  };

  /*
   * Woken by the queue itself, from any replica: a person is waiting through every hop, and the
   * poll below would spend up to two seconds per leg doing nothing. The poll stays as the
   * backstop — a notification is a latency optimisation, and one lost in transit costs one
   * interval, never the work. See repeatAfterEach for why an interval must not be used: an
   * interval would start another sweep every two seconds while a five-minute delivery runs, each
   * claiming a different batch, and this replica's concurrent agent runs would grow with the
   * backlog rather than stopping at the limit it was asked for.
   */
  const listener = await startWorkOfferedListener(
    config.databaseUrl,
    (kind) => {
      if (kind === HANDOFF_KIND) void kick();
    },
  );
  repeatAfterEach(kick, 2_000);
  return listener;
}
