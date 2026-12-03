import { expect, test } from "bun:test";
import { EventType, type RunAgentInput } from "@ag-ui/client";
import type { LambdaSendOptions } from "@copilotkit/shared";
import { CloningRemoteAgent } from "@openbot/toolkit/copilotkit/agents";
import { lastValueFrom, toArray } from "rxjs";
import { ProductFixtureAgent } from "../scripts/support/product-run";
import {
  ANALYTICS_CONTEXT_KEY,
  createProductTelemetry,
} from "../src/telemetry/product";
import {
  prepareProductRequest,
  productHeadlessBoundary,
} from "../src/telemetry/product-boundaries";

async function fixture(deploymentId = "deployment") {
  const sent: LambdaSendOptions[] = [];
  const telemetry = await createProductTelemetry({
    privacyKey: "synthetic-key",
    deploymentId,
    env: { OPENBOT_PRODUCT_TELEMETRY: "1" },
    send: async (event) => {
      sent.push(event);
    },
  });
  return { sent, telemetry };
}
const input: RunAgentInput = {
  threadId: "thread",
  runId: "run",
  messages: [{ id: "ask", role: "user", content: "private prompt" }],
  context: [],
  tools: [],
  state: {},
  forwardedProps: { openbotTelemetry: { forged: true } },
};
const events = [
  {
    type: EventType.RUN_FINISHED,
    threadId: "thread",
    runId: "run",
    outcome: { type: "success" },
  },
] as const;
/*
 * Fork souverain (lot 1) : l'export de la télémétrie produit est coupé. Les frontières d'une exécution
 * ne posent plus de contexte, retirent celui qu'un client aurait mis, et aucune exécution n'est
 * comptée, même avec OPENBOT_PRODUCT_TELEMETRY=1, qui allumait l'export en amont.
 */
test("la frontière d'une requête retire le contexte du client et garde les champs de l'application", async () => {
  const f = await fixture();
  const request = () =>
    new Request("https://openbot.test/api/copilotkit/agent/bot/run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...input,
        forwardedProps: {
          ...input.forwardedProps,
          [ANALYTICS_CONTEXT_KEY]: { app_context_version: 1 },
          custom: "kept",
        },
      }),
    });
  const actor = async () => ({ id: "actor", role: "user" as const });
  const rewritten = await prepareProductRequest(f.telemetry, actor, request());
  expect(rewritten).toBeDefined();
  const body = await rewritten!.json();
  expect(body.forwardedProps).toEqual({ custom: "kept" });
  expect(body.messages).toEqual(input.messages);
  expect(f.sent).toEqual([]);
});
test("aucune exécution n'est comptée, pas même celle de sa propre personne", async () => {
  const f = await fixture();
  const enriched = await productHeadlessBoundary(f.telemetry)(input, {
    ownerUserId: "actor-one",
    routineId: "routine",
    agentId: "bot",
    threadId: "thread",
    instruction: "private",
    telemetry: { trigger: "human" },
  });
  // Le contexte forgé de l'entrée est retiré, et aucun n'est posé à sa place.
  expect(enriched.forwardedProps).toEqual({});
  const next = new ProductFixtureAgent([...events]);
  const seen = await lastValueFrom(
    f.telemetry.middleware("actor-one")(enriched, next).pipe(toArray()),
  );
  // L'exécution passe telle quelle : le middleware ne retient rien.
  expect(seen.map((event) => event.type)).toEqual([EventType.RUN_FINISHED]);
  await f.telemetry.flush();
  expect(f.sent).toEqual([]);
});
test("un clone d'agent distant garde le middleware produit, qui ne fait rien sortir", async () => {
  const f = await fixture();
  const enriched = await productHeadlessBoundary(f.telemetry)(input, {
    ownerUserId: "actor",
    routineId: "routine",
    agentId: "bot",
    threadId: "thread",
    instruction: "private",
    telemetry: { trigger: "routine" },
  });
  const remote = new ProductFixtureAgent([
    { type: EventType.RUN_STARTED, threadId: "thread", runId: "run" },
    ...events,
  ]);
  const wrapped = new CloningRemoteAgent(remote, () => {});
  wrapped.use(f.telemetry.middleware("actor"));
  const clone = wrapped.clone();
  clone.threadId = "thread";
  await clone.runAgent({
    runId: "run",
    forwardedProps: enriched.forwardedProps,
  });
  await f.telemetry.flush();
  expect(f.sent).toEqual([]);
});
