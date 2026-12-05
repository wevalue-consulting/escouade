// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

// Escouade (#32) : en production, un enregistrement n'a pas de destination (src/shared/destination.ts). Le transport
// vers une passerelle reste dans le code ; les tests qui l'éprouvent lui en donnent une : la fausse passerelle, qui
// remet une passe pour chaque trajectoire, comme le faisait la route d'OpenBot retirée avec Learning
// (`/api/copilotkit/trajectory/<id>/connect`). Seul un test peut ainsi rallumer l'enregistrement.
import type { TrajectoryGrant } from "@openbot/shared/recorder-api";
import {
  GrantError,
  type GrantVerdict,
  PASS_HINTS,
} from "../../src/offscreen/grant";
import type { CaptureDestination } from "../../src/shared/destination";
import type { FakeGateway } from "./fake-gateway";

/** One ask for a pass: the trajectory, and the bearer of the person it was asked as. */
export type PassAsk = { trajectoryId: string; token: string };

/** The pass the fake gateway hands for one trajectory. */
export function gatewayGrant(
  gateway: FakeGateway,
  trajectoryId: string,
): TrajectoryGrant {
  return {
    joinToken: gateway.mintToken(trajectoryId),
    realtime: {
      clientUrl: `${gateway.url}/client`,
      topic: `trajectory:${trajectoryId}`,
    },
  };
}

/** What a pass that could not reach anyone was answered: it is asked again. */
const BUSY =
  "OpenBot's backend is busy or unreachable. Retrying; nothing is lost.";

/**
 * A destination on the fake gateway. Every ask is logged in `asks`, in order. As OpenBot's pass route did, the ask goes
 * over the network first: once the gateway has stopped, it is answered as unreachable and retried, so a document a test
 * left behind never gets a pass for a gateway that is gone. Then `refuse`, when it answers a verdict, refuses the ask
 * with it (a GrantError, as the transport takes a refusal); otherwise the gateway hands a pass.
 */
export function gatewayDestination(
  gateway: () => FakeGateway,
  options: {
    asks?: PassAsk[];
    refuse?: (ask: PassAsk) => GrantVerdict | null | undefined;
  } = {},
): CaptureDestination {
  return async ({ token }, trajectoryId) => {
    const ask = { trajectoryId, token };
    options.asks?.push(ask);
    const current = gateway();
    try {
      await fetch(`${current.httpUrl}/`, { method: "HEAD" });
    } catch {
      throw new GrantError({ kind: "retry", reason: BUSY });
    }
    const verdict = options.refuse?.(ask);
    if (verdict) throw new GrantError(verdict);
    return gatewayGrant(current, trajectoryId);
  };
}

/** The refusals the tests answer a pass with: the verdicts OpenBot's answers were read as before #32. */
export const refusals = {
  /** Only an operator could fix it: the events are kept until the next browser start. */
  parked: (): GrantVerdict => ({
    kind: "park",
    code: "INTELLIGENCE_RUNTIME_REQUIRED",
    hint: PASS_HINTS.INTELLIGENCE_RUNTIME_REQUIRED,
  }),
  /** It cannot be told from a passing refusal: the events are kept, and the pass asked again every 5 minutes. */
  held: (): GrantVerdict => ({
    kind: "hold",
    code: "TRAJECTORIES_NOT_ENABLED",
    hint: PASS_HINTS.TRAJECTORIES_NOT_ENABLED,
  }),
  /** The person's connection is gone: everything is kept for them until they connect again. */
  signedOut: (
    reason: "revoked" | "removed" | "organization" = "revoked",
  ): GrantVerdict => ({ kind: "signed-out", reason }),
};
