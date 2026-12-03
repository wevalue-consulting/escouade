import { expect, test } from "bun:test";
import { observedProductRun } from "../scripts/support/product-run";
import {
  parseConsumption,
  productExportEnabled,
  projectAuditMilestone,
  scopedProductUser,
} from "../src/telemetry/product";

/*
 * Fork souverain (lot 1) : l'export de la télémétrie produit vers CopilotKit est coupé, sans option
 * pour le rallumer. En amont, OPENBOT_PRODUCT_TELEMETRY=1 ou la distribution desktop l'allumaient ;
 * les tests ci-dessous gardent ces réglages et vérifient que rien ne sort malgré eux.
 */
test("le fork n'exporte jamais : ni l'accord amont, ni la distribution desktop ne rallument l'export", () => {
  for (const env of [
    {},
    { OPENBOT_DISTRIBUTION: "desktop" },
    { OPENBOT_PRODUCT_TELEMETRY: "1" },
    { OPENBOT_PRODUCT_TELEMETRY: "true" },
    { OPENBOT_DISTRIBUTION: "desktop", OPENBOT_PRODUCT_TELEMETRY: "1" },
    { OPENBOT_DISTRIBUTION: "desktop", OPENBOT_PRODUCT_TELEMETRY: "0" },
    { OPENBOT_PRODUCT_TELEMETRY: "1", DO_NOT_TRACK: "1" },
  ])
    expect({ env, enabled: productExportEnabled(env) }).toEqual({
      env,
      enabled: false,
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

import { EventType } from "@ag-ui/client";
import type { LambdaSendOptions } from "@copilotkit/shared";
import { createProductTelemetry } from "../src/telemetry/product";

/** L'adaptateur, avec l'accord qui allumait l'export en amont, et tout ce qu'il tenterait d'envoyer. */
async function adapter(
  env: Record<string, string | undefined> = { OPENBOT_PRODUCT_TELEMETRY: "1" },
) {
  const sent: LambdaSendOptions[] = [];
  const warnings: string[] = [];
  const telemetry = await createProductTelemetry({
    privacyKey: "synthetic-key",
    deploymentId: "deployment-one",
    env,
    send: async (event) => {
      sent.push(event);
    },
    warn: (reason) => warnings.push(reason),
  });
  return { sent, warnings, telemetry };
}
test("une exécution réussie, même avec l'accord amont, n'envoie rien et ne reçoit aucun contexte", async () => {
  const f = await adapter();
  expect(f.telemetry.enabled()).toBe(false);
  const first = await observedProductRun(f.telemetry);
  const second = await observedProductRun(f.telemetry);
  // Aucun contexte préparé : l'exécution ne porte rien qu'un service tiers pourrait relire.
  expect(first.forwardedProps.openbotTelemetry).toBeUndefined();
  expect(second.forwardedProps.openbotTelemetry).toBeUndefined();
  expect(f.sent).toEqual([]);
  expect(f.warnings).toEqual([]);
});
test("ni l'annulation, ni l'interruption, ni l'erreur d'un sous-agent ne font sortir un événement", async () => {
  const f = await adapter();
  await observedProductRun(f.telemetry, {
    run: "cancelled",
    events: [
      {
        type: EventType.RUN_FINISHED,
        threadId: "thread-one",
        runId: "cancelled",
        outcome: { type: "cancelled" },
      },
    ],
  });
  await observedProductRun(f.telemetry, {
    run: "interrupted",
    events: [
      {
        type: EventType.RUN_FINISHED,
        threadId: "thread-one",
        runId: "interrupted",
        outcome: { type: "interrupt", interrupts: [] },
      },
    ],
  });
  await observedProductRun(f.telemetry, {
    run: "missing",
    events: [
      { type: EventType.RUN_STARTED, threadId: "thread-one", runId: "missing" },
    ],
  });
  await observedProductRun(f.telemetry, {
    run: "child",
    parent: "root",
    trigger: "subagent",
    events: [{ type: EventType.RUN_ERROR, message: "private-error" }],
  });
  expect(f.sent).toEqual([]);
  expect(f.warnings).toEqual([]);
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
test("un événement d'audit de la liste autorisée reste dans l'audit local et ne sort pas", async () => {
  const f = await adapter();
  const event = {
    id: "audit-existing",
    eventType: "mcp.account_connected",
    targetType: "mcp_server",
    initiatorKind: "person" as const,
    initiatorId: null,
    payload: {
      actor: "private-user",
      server: "private-server",
      scope: "private-scope",
    },
  };
  // Il a son jalon : c'est lui que l'export amont aurait envoyé.
  expect(projectAuditMilestone(event)).not.toBeNull();
  await f.telemetry.recordAudit(event);
  await f.telemetry.recordAudit(event);
  expect(f.sent).toEqual([]);
});
test("la lecture d'un résultat par une personne n'est pas transmise", async () => {
  const f = await adapter();
  const event = {
    kind: "result_viewed" as const,
    threadId: "thread",
    messageId: "message",
    surface: "web" as const,
  };
  await f.telemetry.consume("actor", event);
  await f.telemetry.consume("actor", event);
  expect(f.sent).toEqual([]);
});
test("le transport n'est jamais appelé, même quand il échouerait", async () => {
  const warnings: string[] = [];
  let calls = 0;
  const telemetry = await createProductTelemetry({
    privacyKey: "synthetic",
    env: { OPENBOT_PRODUCT_TELEMETRY: "1" },
    warn: (r) => warnings.push(r),
    send: async () => {
      calls += 1;
      throw Error("private transport failure");
    },
  });
  await observedProductRun(telemetry);
  await telemetry.consume("actor", {
    kind: "result_copied",
    threadId: "thread",
    messageId: "message",
    surface: "desktop",
  });
  await telemetry.stopKnown("actor", "run-one", "cancelled");
  await telemetry.flush();
  expect(calls).toBe(0);
  expect(warnings).toEqual([]);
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
