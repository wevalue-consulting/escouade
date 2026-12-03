import { expect, test } from "bun:test";
import { observedProductRun } from "../scripts/support/product-run";
import {
  parseConsumption,
  productExportEnabled,
  projectAuditMilestone,
  scopedProductUser,
} from "../src/telemetry/product";

// Fork souverain (lot 1) : l'export de la télémétrie produit vers CopilotKit est coupé sans option.
// Ni la distribution desktop ni un accord explicite ne le rouvrent.
test("le fork n'exporte jamais la télémétrie produit, quel que soit l'environnement", () => {
  for (const env of [
    {},
    { OPENBOT_DISTRIBUTION: "desktop" },
    { OPENBOT_PRODUCT_TELEMETRY: "1" },
    { OPENBOT_PRODUCT_TELEMETRY: "true" },
    { OPENBOT_DISTRIBUTION: "desktop", OPENBOT_PRODUCT_TELEMETRY: "1" },
    { OPENBOT_PRODUCT_TELEMETRY: "1", DO_NOT_TRACK: "1" },
  ])
    expect({ env, export: productExportEnabled(env) }).toEqual({
      env,
      export: false,
    });
});

test("pseudonyms are stable, deployment scoped, and never raw users", () => {
  const one = scopedProductUser(
    "salt-one",
    "deployment-one",
    "private@example.test",
  );
  expect(one).toBe(
    scopedProductUser("salt-one", "deployment-one", "private@example.test"),
  );
  expect(one).not.toBe(
    scopedProductUser("salt-one", "deployment-two", "private@example.test"),
  );
  expect(one).not.toBe(
    scopedProductUser("salt-one", "deployment-one", "another-user"),
  );
  expect(one).not.toContain("private");
});

test("audit export projects closed categories only and discards raw content", () => {
  expect(
    projectAuditMilestone({
      eventType: "mcp.call_succeeded",
      payload: {
        arguments: "private",
        result: "private",
        url: "https://private",
      },
    }),
  ).toEqual({
    capability: "connection",
    stage: "use",
    outcome: "completed",
    actor_kind: "automation",
  });
  expect(
    projectAuditMilestone({
      eventType: "mcp.authorization_cancelled",
      payload: {},
    })?.outcome,
  ).toBe("cancelled");
  expect(
    projectAuditMilestone({
      eventType: "approval.person_decided",
      payload: { decision: "deny" },
    })?.capability,
  ).toBe("approval");
  expect(
    projectAuditMilestone({ eventType: "not.allowlisted", payload: {} }),
  ).toBeNull();
});

test.each([
  {
    label: "verified",
    payload: { verified: true, action: "private-probe" },
    outcome: "completed",
  },
  {
    label: "observed failed check",
    payload: { verified: false, action: "private-probe" },
    outcome: "failed",
  },
  {
    label: "unchecked connection",
    payload: { verified: false, action: null },
    outcome: "attempted",
  },
  {
    label: "unreachable check",
    payload: { verified: false, action: null, unreachable: "private-failure" },
    outcome: "attempted",
  },
  {
    label: "missing verification evidence",
    payload: { action: "private-probe" },
    outcome: "attempted",
  },
] as const)(
  "connection verification projects $label without exporting probe details",
  ({ payload, outcome }) => {
    expect(
      projectAuditMilestone({ eventType: "mcp.connection_verified", payload }),
    ).toEqual({
      capability: "connection",
      stage: "setup",
      outcome,
      actor_kind: "human",
    });
  },
);

test("consumption accepts existing actions and refuses identity/content injection", () => {
  const valid = {
    kind: "result_viewed",
    threadId: "thread",
    messageId: "message",
    surface: "web",
  } as const;
  expect(parseConsumption(valid)).toEqual(valid);
  expect(parseConsumption({ ...valid, userId: "forged" })).toBeNull();
  expect(parseConsumption({ ...valid, messageId: "x".repeat(257) })).toBeNull();
  expect(
    parseConsumption({ ...valid, kind: "notification_opened" }),
  ).toBeNull();
});

import type { LambdaSendOptions } from "@copilotkit/shared";
import { createProductTelemetry } from "../src/telemetry/product";

async function adapter(
  env: Record<string, string | undefined> = { OPENBOT_PRODUCT_TELEMETRY: "1" },
) {
  const sent: LambdaSendOptions[] = [];
  const telemetry = await createProductTelemetry({
    privacyKey: "synthetic-key",
    deploymentId: "deployment-one",
    env,
    send: async (event) => {
      sent.push(event);
    },
  });
  return { sent, telemetry };
}
// La même règle, vue de l'adaptateur : même avec l'accord donné, un run, un audit et une
// consommation ne préparent, ne collectent et n'envoient rien.
test("avec l'accord donné, le fork ne prépare, ne collecte et n'envoie rien", async () => {
  const f = await adapter({
    OPENBOT_PRODUCT_TELEMETRY: "1",
    OPENBOT_DISTRIBUTION: "desktop",
  });
  await observedProductRun(f.telemetry);
  await f.telemetry.recordAudit({
    id: "audit",
    eventType: "bot.created",
    actorUserId: "private",
    targetType: "bot",
    initiatorKind: "person",
    initiatorId: null,
    payload: {},
  });
  await f.telemetry.consume("actor", {
    kind: "result_viewed",
    threadId: "thread",
    messageId: "message",
    surface: "web",
  });
  expect(f.sent).toHaveLength(0);
  expect(
    await f.telemetry.prepare({
      actorUserId: "private",
      threadId: "thread",
      runId: "run",
      trigger: "human",
      surface: "web",
    }),
  ).toBeUndefined();
});
test("opt-out prevents preparation, audit collection, and sending", async () => {
  const f = await adapter({
    OPENBOT_PRODUCT_TELEMETRY: "1",
    DO_NOT_TRACK: "1",
  });
  await observedProductRun(f.telemetry);
  await f.telemetry.recordAudit({
    id: "audit",
    eventType: "bot.created",
    actorUserId: "private",
    targetType: "bot",
    initiatorKind: "person",
    initiatorId: null,
    payload: {},
  });
  expect(f.sent).toHaveLength(0);
  expect(
    await f.telemetry.prepare({
      actorUserId: "private",
      threadId: "thread",
      runId: "run",
      trigger: "human",
      surface: "web",
    }),
  ).toBeUndefined();
});
test("adapter has no database, persistence, signing or outbox dependency", async () => {
  const source = await Bun.file(
    new URL("../src/telemetry/product.ts", import.meta.url),
  ).text();
  for (const forbidden of [
    "ProductStore",
    "enterpriseSettings",
    "../db/",
    "randomBytes",
    "timingSafeEqual",
    "first_human_success",
  ])
    expect(source).not.toContain(forbidden);
});
