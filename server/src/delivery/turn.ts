// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { isThreadBusy } from "@openbot/toolkit/lease";
import type { TurnRunner } from "@openbot/toolkit/run-turn";
import type { AgentActor } from "../agents/profile-types";
import { PERSON_INITIATOR } from "../audit";
import type { ChannelStore } from "../channels/routes";
import { deliveryLineage } from "../telemetry/product-boundaries";
import type { createDeliveryRouter } from "./router";
import type { DeliveryScope } from "./types";

type RunTurn = Parameters<typeof createDeliveryRouter>[0]["runTurn"];

/**
 * Le tour d'un message reçu (Slack, Teams, SMS, application mobile), lancé par le routeur des
 * messages reçus (`router.ts`), en direct ou après avoir attendu (#430) : la ligne de la
 * conversation, l'état « travaille » posé puis vidé quoi qu'il arrive, et le tour de la personne
 * lancé par le lanceur des reprises, dont la porte d'admission est celle des tours sans navigateur.
 *
 * Escouade (#430) : sorti de `index.ts`, comme le tour d'une prise de la file
 * (`channels/file-d-attente-serveur.ts`, `queueTurn`). Un tour refusé par le verrou n'a pas tourné :
 * il retire son inscription de l'état « travaille » sans rien annoncer (`forgetTurn`), pour ne pas
 * éteindre le point « au travail » du tour qui tient la conversation (#512). Le routeur le fait
 * attendre la fin de ce tour.
 */
export function deliveryTurn(deps: {
  authoriseScope: (scope: DeliveryScope) => Promise<boolean>;
  actorFor: (userId: string) => Promise<AgentActor>;
  channels: Pick<ChannelStore, "recordActivity" | "signalBusy">;
  /** Retire ce tour de l'état « travaille » du fil sans rien annoncer (`forgetTurn`). */
  forgetTurn: (threadId: string, turn: string) => Promise<void>;
  runner: TurnRunner;
}): RunTurn {
  return async (input) => {
    if (!(await deps.authoriseScope(input)))
      throw new Error(
        "The delivery owner no longer has access to this conversation.",
      );
    const actor = await deps.actorFor(input.ownerUserId);
    await deps.channels.recordActivity(
      actor,
      input.channelId,
      { text: input.text, agentId: null, at: new Date() },
      { id: `delivery-input:${input.runId}` },
    );
    const busyTurn = `livraison:${input.runId}`;
    await deps.channels.signalBusy(input.threadId, true, busyTurn);
    let refused = false;
    try {
      const result = await deps.runner({
        ownerUserId: input.ownerUserId,
        routineId: `delivery:${input.runId}`,
        runId: input.runId,
        agentId: input.agentId,
        threadId: input.threadId,
        instruction: input.text,
        userMessage: {
          id: `delivery:${input.runId}`,
          role: "user",
          content: input.text,
        },
        initiator: PERSON_INITIATOR,
        telemetry: deliveryLineage(input.source, input.runId),
        signal: input.signal,
      });
      if (result.replyText)
        await deps.channels.recordActivity(
          actor,
          input.channelId,
          { text: result.replyText, agentId: input.agentId, at: new Date() },
          { id: `delivery-reply:${input.runId}` },
        );
      return result;
    } catch (error) {
      refused = isThreadBusy(error);
      throw error;
    } finally {
      // Refusé par le verrou, la conversation est à un autre tour : son point reste allumé.
      if (refused) await deps.forgetTurn(input.threadId, busyTurn);
      else await deps.channels.signalBusy(input.threadId, false, busyTurn);
    }
  };
}
