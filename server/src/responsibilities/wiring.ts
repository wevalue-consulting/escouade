import { productHeadlessBoundary } from "../telemetry/product-boundaries";
import { buildResponsibilityTurn } from "@openbot/shared/responsibility-turn";
import type { ComponentCatalog } from "@openbot/toolkit/ports";
import { isThreadBusy } from "@openbot/toolkit/lease";
import {
  createTurnRunner,
  type ThreadPlatform,
  type RunnerLike,
} from "@openbot/toolkit/run-turn";
import { z } from "zod";
import { canUseComputer } from "../agents/computer-access";
import type { AgentProfileStore } from "../agents/profile-store";
import type { AgentActor } from "../agents/profile-types";
import { serverTurnAdmission } from "../agents/turn-admission";
import {
  parseApprovalContinuation,
  parseApprovalResult,
} from "../approvals/types";
import type { AuditInitiator, AuditStore } from "../audit";
import type { ChannelStore } from "../channels/routes";
import type { ComputerGateway } from "../computer/gateway";
import { createHeadlessComputerTools } from "../computer/headless-tools";
import type { Veiller } from "../computer/help-queue";
import type { Database } from "../db/client";
import type { DeliveryScope } from "../delivery/types";
import { markUntrusted } from "../untrusted-content";
import { createWorkQueue } from "../work/queue";
import {
  type BusyRetry,
  createResponsibilityEngine,
  type ResponsibilityEngine,
} from "./engine";
import { responsibilityTools } from "./tools";
import { type ResponsibilityStore, whyItRepeats } from "./types";

/**
 * The deployment's responsibility engine: a responsibility's turn, with the computer when the Bot
 * may use it and the responsibility's own tools, and its reply posted to the channel it watches.
 *
 * Moved out of index.ts verbatim. `notify` is taken as a function because delivery is assigned after
 * this is created, and a reply reads it when it is posted, never when this is built.
 */
export function createServerResponsibilityEngine(deps: {
  productTelemetry?: import("../telemetry/product").ProductTelemetry;
  database: Database;
  responsibilityStore: ResponsibilityStore;
  threadPlatform: ThreadPlatform;
  routineAgentRunner: RunnerLike;
  componentCatalog: ComponentCatalog;
  buildAgentFor: Parameters<typeof createTurnRunner>[0]["buildAgentFor"];
  actorFor: (ownerUserId: string) => Promise<AgentActor>;
  computerGateway: ComputerGateway | undefined;
  servicesEnabled?: boolean;
  agentProfileStore: AgentProfileStore;
  bootAuditStore: AuditStore;
  signInService: Parameters<typeof createHeadlessComputerTools>[0]["signIn"];
  /** Escouade (#1868) : le run arrêté sur son ordinateur reprend quand la personne a répondu. */
  veiller?: Veiller;
  channelStore: Pick<ChannelStore, "recordActivity" | "signalBusy">;
  /**
   * Escouade (#1926) : retire un tour refusé par le verrou de la conversation, sans éteindre le point
   * « au travail » du tour qui la tient. Exigé, pour que le câblage ne puisse pas l'oublier.
   */
  retirerLeTour: (threadId: string, turn: string) => Promise<void>;
  notify: (
    scope: DeliveryScope,
    input: { id: string; kind: "reply"; text: string },
  ) => Promise<void>;
  /** How long a run waits for a busy conversation. `BUSY_RETRY` unless a test says otherwise. */
  busyRetry?: BusyRetry;
}): ResponsibilityEngine {
  const {
    database,
    responsibilityStore,
    threadPlatform,
    routineAgentRunner,
    componentCatalog,
    buildAgentFor,
    actorFor,
    computerGateway,
    agentProfileStore,
    bootAuditStore,
    signInService,
    channelStore,
    retirerLeTour,
  } = deps;
  const responsibilityQueue = createWorkQueue(database);
  const responsibilityEngine: ResponsibilityEngine = createResponsibilityEngine(
    {
      store: responsibilityStore,
      queue: responsibilityQueue,
      ...(deps.busyRetry ? { busyRetry: deps.busyRetry } : {}),
      runTurn: async (context) => {
        const initiator: AuditInitiator = {
          kind: "responsibility",
          id: context.responsibilityId,
        };
        const tools = responsibilityTools({
          store: responsibilityStore,
          engine: responsibilityEngine,
          ownerUserId: context.ownerUserId,
          agentId: context.agentId,
          channelId: context.channelId,
          responsibilityRunId: context.runId,
        });
        const runner = createTurnRunner({
          ...(deps.productTelemetry
            ? {
                prepareRunInput: productHeadlessBoundary(deps.productTelemetry),
                onKnownStop: deps.productTelemetry.stopKnown,
              }
            : {}),
          admission: serverTurnAdmission,
          intelligence: threadPlatform,
          runner: routineAgentRunner,
          components: componentCatalog,
          buildAgentFor: (input) => buildAgentFor({ ...input, initiator }),
          toolsForTurn: async () => {
            const actor = await actorFor(context.ownerUserId);
            // L'objectif utilise le poste autorisé pour son propriétaire.
            const computer =
              computerGateway &&
              canUseComputer(
                await agentProfileStore
                  .get(actor, context.agentId)
                  .catch(() => null),
                actor,
                deps.servicesEnabled,
              )
                ? createHeadlessComputerTools({
                    gateway: computerGateway,
                    seat: await computerGateway.seatFor(
                      context.agentId,
                      actor.id,
                    ),
                    actor: { id: actor.id, userId: actor.id, initiator },
                    auditStore: bootAuditStore,
                    ...(deps.veiller ? { veiller: deps.veiller } : {}),
                    ...(signInService ? { signIn: signInService } : {}),
                  })
                : [];
            return [
              ...computer,
              ...tools.map((tool) => ({
                definition: {
                  name: tool.name,
                  description: tool.description,
                  parameters: z.toJSONSchema(tool.parameters),
                },
                execute: (args: unknown) => tool.execute(args),
              })),
            ];
          },
        });
        const saved = context.continuation;
        const snapshot = saved
          ? parseApprovalContinuation(saved.waiting.continuation)
          : undefined;
        const toolResult = saved
          ? parseApprovalResult(saved.response)
          : undefined;
        /*
         * Escouade (#1926) : la conversation se dit « au travail » le temps du tour, sous le nom de ce
         * passage. Sans ce signal, un message écrit pendant le tour partait aussitôt et le verrou le
         * refusait, au lieu d'attendre la fin. Un signal perdu ne fait pas échouer l'objectif.
         */
        const turn = `objectif:${context.runId}`;
        await channelStore
          .signalBusy(context.threadId, true, turn)
          .catch(() => {});
        // Refusé par le verrou, le tour n'a rien fait : la conversation est à un autre.
        let refuse = false;
        try {
          return await runner({
            ownerUserId: context.ownerUserId,
            routineId: context.responsibilityId,
            agentId: context.agentId,
            threadId: context.threadId,
            initiator,
            signal: context.signal,
            ...(snapshot && toolResult
              ? {
                  continuation: {
                    snapshot,
                    result: toolResult,
                    messageId: `responsibility-result:${context.runId}:${snapshot.toolCallId}`,
                  },
                }
              : {}),
            instruction: buildResponsibilityTurn({
              instruction: context.instruction,
              successCriteria: context.successCriteria,
              progress: context.progress,
              trigger: context.event,
              eventData: markUntrusted(
                JSON.stringify(context.event.payload),
                `${context.event.source} event`,
              ),
              responsibilityId: context.responsibilityId,
              ...(context.repeats
                ? { repeats: whyItRepeats(context.repeats) }
                : {}),
            }),
          });
        } catch (error) {
          refuse = isThreadBusy(error);
          throw error;
        } finally {
          await (refuse
            ? retirerLeTour(context.threadId, turn)
            : channelStore.signalBusy(context.threadId, false, turn)
          ).catch(() => {});
        }
      },
      onReply: async (context, text) => {
        await channelStore.recordActivity(
          await actorFor(context.ownerUserId),
          context.channelId,
          { text, agentId: context.agentId, at: new Date() },
          { id: `responsibility:${context.runId}` },
        );
        await deps.notify(
          {
            ownerUserId: context.ownerUserId,
            channelId: context.channelId,
            agentId: context.agentId,
            threadId: context.threadId,
          },
          { id: `responsibility:${context.runId}`, kind: "reply", text },
        );
      },
    },
  );
  return responsibilityEngine;
}
