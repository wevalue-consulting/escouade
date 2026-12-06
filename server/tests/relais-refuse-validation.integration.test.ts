// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#394) : un passage de relais refusé à la validation est inscrit au registre comme les
 * autres refus de relais, et la vue « Refusés » le montre.
 *
 * Le bureau des relais (`agents/handoff.ts`) inscrit chacun de ses refus (`agent.handoff_refused`) :
 * plafond, collègue IA introuvable, non accordé. Refusé par la personne à la carte de validation, le
 * relais ne laissait que la décision (`approval.person_decided`), que la vue « Refusés » ne montre
 * pas (#364, tranché) : l'action qu'un refus arrête y a sa propre ligne, et celle-ci n'en avait pas.
 * Refait ensuite dans la même conversation, il était refusé à la porte sans aucune ligne non plus.
 *
 * Réels : le magasin des validations et sa porte, le registre, le lecteur de la route du registre,
 * avec la requête de la vue « Refusés » telle que la page l'envoie (`REFUSED_VIEW`, importée). Les
 * outils passent par `createCoordinationTools`, comme dans un run (`toolsForRun`) et comme depuis un
 * collègue distant ou une reprise (`call`). Simulé : le bureau, qui compte ce qu'on lui envoie ; rien
 * ne doit lui arriver.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { REFUSED_VIEW } from "../../app/src/lib/audit/outcome";
import type { RunAssertion } from "../src/agents/callback-token";
import type { HandoffDesk } from "../src/agents/handoff";
import {
  createCoordinationTools,
  HANDOFF_TOOL,
} from "../src/agents/handoff-tool";
import {
  ALREADY_WAITING,
  createApprovalService,
  DECLINED_BY_PERSON,
} from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import {
  type ApprovalContinuation,
  withApprovalContext,
} from "../src/approvals/types";
import {
  auditQueryFromUrl,
  createAuditReader,
  createAuditStore,
} from "../src/audit";
import { createDatabase } from "../src/db/client";
import { auditEvents } from "../src/db/schema";
import { users } from "../src/db/schema/core";
import { workItems } from "../src/db/schema/work";
import { REFUSAL_MARKER } from "../src/plugins/tools";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `relais-refuse-${randomUUID().slice(0, 8)}`;
const owner = `${prefix}-owner`;
const store = createApprovalStore(database);
const service = createApprovalService(store);
const reader = createAuditReader(database);

/** Le bureau : il ne doit jamais être appelé, le relais étant refusé avant lui. */
let sent = 0;
const desk: HandoffDesk = {
  send: async () => {
    sent += 1;
    return { ok: true, to: "research", toName: "Research" };
  },
};
const coordination = createCoordinationTools({
  desk,
  caps: { maxDepth: 2, maxPerRun: 3 },
  botsReachableFrom: async () => ["research"],
  route: async () => ({ reached: "nobody" }),
  auditStore: createAuditStore(database),
  authoriseRun: async () => true,
  approvalGate: (candidate) => service.gate(candidate),
});

const ARGS = { bot: "Research", task: "Trouve la fenêtre de la panne" };

/** Un appel de `message_bot` dans cette conversation, tel que le run le porte. */
function appel(
  run: RunAssertion,
  toolCallId = randomUUID(),
): ApprovalContinuation {
  return {
    runId: run.runId,
    threadId: run.threadId as string,
    toolCallId,
    toolName: HANDOFF_TOOL,
    args: ARGS,
    messages: [
      { id: "u1", role: "user", content: "Demande à Research la fenêtre" },
      {
        id: "a1",
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: toolCallId,
            type: "function",
            function: { name: HANDOFF_TOOL, arguments: JSON.stringify(ARGS) },
          },
        ],
      },
    ],
    state: {},
    context: [],
    forwardedProps: {},
  };
}

/** Le relais, tel qu'un run de ce collègue IA l'appelle. */
async function relais(run: RunAssertion, continuation: ApprovalContinuation) {
  const tool = (await coordination.toolsForRun(run)).find(
    (candidate) => candidate.name === HANDOFF_TOOL,
  );
  if (!tool) throw new Error("le relais n'est pas offert à ce run");
  return withApprovalContext(continuation, () => tool.execute(ARGS));
}

/** Les lignes de refus de relais de ce collègue IA, les plus anciennes d'abord. */
async function refus(bot: string) {
  return database
    .select({ id: auditEvents.id, payload: auditEvents.payload })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.eventType, "agent.handoff_refused"),
        eq(auditEvents.targetId, bot),
      ),
    )
    .orderBy(asc(auditEvents.createdAt));
}

/** Ce que rend la vue « Refusés » pour ce collègue IA, par identifiant. */
async function vueRefuses(bot: string): Promise<string[]> {
  const url = new URL(`http://localhost/api/admin/audit-events${REFUSED_VIEW}`);
  url.searchParams.set("targetId", bot);
  url.searchParams.set("limit", "100");
  const page = await reader.list(auditQueryFromUrl(url));
  return page.events.map((event) => event.id).sort();
}

/**
 * Un relais demandé à la carte, que la personne refuse, puis la reprise de la conversation, comme le
 * serveur la fait : elle ne relance pas l'outil, elle rend à la conversation le refus enregistré.
 */
async function refuseALaCarte(bot: string) {
  const run: RunAssertion = {
    actorId: owner,
    botId: bot,
    runId: randomUUID(),
    threadId: `${prefix}-thread-${randomUUID()}`,
    depth: 0,
  };
  const continuation = appel(run);
  const asked = await relais(run, continuation).catch(
    (error: unknown) => error,
  );
  expect(asked).toBeInstanceOf(HeadlessToolSuspension);
  // Demandé, et rien de refusé encore.
  expect(await refus(bot)).toEqual([]);

  const [request] = (await store.list(owner)).filter(
    (row) => row.action.threadId === run.threadId,
  );
  if (!request) throw new Error("le relais n'a pas été demandé à la personne");
  await service.decide(owner, request.id, "deny");
  const continued: { content: string; error?: string }[] = [];
  await service.resume(owner, request.id, {
    validate: async () => {
      throw new Error("un refus ne se revérifie pas");
    },
    execute: async () => {
      throw new Error("un refus ne s'exécute pas");
    },
    continue: async ({ result }) => {
      continued.push(result);
    },
  });
  expect(continued).toEqual([
    { content: DECLINED_BY_PERSON, error: DECLINED_BY_PERSON },
  ]);
  return { run, continuation };
}

beforeAll(async () => {
  await database
    .insert(users)
    .values({ id: owner, email: `${owner}@example.test` });
  // « Demander avant les changements » : le relais est demandé à la personne.
  await store.setEnabled(owner, true);
});

afterAll(async () => {
  const ids = (await store.list(owner)).map((request) => request.id);
  if (ids.length)
    await database
      .delete(workItems)
      .where(
        and(eq(workItems.kind, "approval.resume"), inArray(workItems.key, ids)),
      );
  await database.delete(users).where(eq(users.id, owner));
  await database.$client.close();
});

describe("#394 : un relais refusé à la validation est un refus de relais au registre", () => {
  test("refusé à la carte : une ligne agent.handoff_refused, dans « Refusés », et rien n'est envoyé", async () => {
    const bot = `${prefix}-carte`;
    sent = 0;
    const { run } = await refuseALaCarte(bot);

    const lignes = await refus(bot);
    // La forme de la ligne du bureau des relais (`handoffRefusedRow`), le motif en plus.
    expect(lignes.map((ligne) => ligne.payload)).toEqual([
      {
        bot,
        from: bot,
        target: "Research",
        run: run.runId,
        depth: 0,
        reason: "person_declined",
      },
    ]);
    expect(await vueRefuses(bot)).toEqual(lignes.map((ligne) => ligne.id));
    expect(sent).toBe(0);
  });

  test("refait sans que la personne ait reparlé : refusé à la porte, inscrit aussi ; la même demande rejouée n'écrit rien de plus", async () => {
    const bot = `${prefix}-porte`;
    sent = 0;
    const { run, continuation } = await refuseALaCarte(bot);

    // Le même relais, dans la même conversation : la porte le refuse sans redemander.
    await expect(relais(run, appel(run))).resolves.toBe(
      `That handoff was not sent: ${DECLINED_BY_PERSON}`,
    );
    // Et par le chemin d'un collègue distant ou d'une reprise.
    await expect(
      withApprovalContext(appel(run), () =>
        coordination.call({ name: HANDOFF_TOOL, args: ARGS, run }),
      ),
    ).resolves.toEqual({
      text: `${REFUSAL_MARKER} That handoff was not sent: ${DECLINED_BY_PERSON}`,
      isError: true,
    });
    // L'appel déjà répondu, rejoué tel quel : rien de nouveau n'a été refusé.
    await expect(relais(run, continuation)).resolves.toBe(
      `That handoff was not sent: ${DECLINED_BY_PERSON}`,
    );

    const lignes = await refus(bot);
    expect(
      lignes.map((ligne) => (ligne.payload as { reason?: string }).reason),
    ).toEqual(["person_declined", "approval", "approval"]);
    expect(await vueRefuses(bot)).toEqual(
      lignes.map((ligne) => ligne.id).sort(),
    );
    expect(sent).toBe(0);
  });

  /*
   * Revue de la PR 396 : `reason: approval` dit aussi ce cas, où la personne n'a rien refusé. La
   * décision à côté les distingue : la porte ne juge pas ce second appel, aucune ligne
   * `approval.evaluated` ne le nomme.
   */
  test("refait pendant que le premier attend la personne : refusé à la porte, inscrit `approval`, sans décision", async () => {
    const bot = `${prefix}-attente`;
    sent = 0;
    const run: RunAssertion = {
      actorId: owner,
      botId: bot,
      runId: randomUUID(),
      threadId: `${prefix}-thread-${randomUUID()}`,
      depth: 0,
    };
    const premier = appel(run);
    const asked = await relais(run, premier).catch((error: unknown) => error);
    expect(asked).toBeInstanceOf(HeadlessToolSuspension);

    const second = appel(run);
    await expect(relais(run, second)).resolves.toBe(
      `That handoff was not sent: ${ALREADY_WAITING}`,
    );

    const lignes = await refus(bot);
    expect(
      lignes.map((ligne) => (ligne.payload as { reason?: string }).reason),
    ).toEqual(["approval"]);
    /** Les décisions de la porte sur un appel, par son identifiant. */
    const decisionsSur = (toolCallId: string) =>
      database
        .select({ payload: auditEvents.payload })
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.eventType, "approval.evaluated"),
            sql`${auditEvents.payload} -> 'call' ->> 'toolCallId' = ${toolCallId}`,
          ),
        );
    // Le premier appel a sa décision (demander) ; le second n'en a aucune.
    expect(await decisionsSur(premier.toolCallId)).toHaveLength(1);
    expect(await decisionsSur(second.toolCallId)).toEqual([]);
    expect(sent).toBe(0);
  });

  test("sans conversation où demander : non envoyé, et rien d'inscrit, comme pour un ordinateur ou une application", async () => {
    const bot = `${prefix}-sans-conversation`;
    sent = 0;
    const run: RunAssertion = {
      actorId: owner,
      botId: bot,
      runId: randomUUID(),
      threadId: `${prefix}-thread-${randomUUID()}`,
      depth: 0,
    };
    const tool = (await coordination.toolsForRun(run)).find(
      (candidate) => candidate.name === HANDOFF_TOOL,
    );

    // Hors de tout appel d'une conversation : personne à qui demander, rien n'a été refusé.
    await expect(tool?.execute(ARGS)).resolves.toStartWith(
      "That handoff was not sent: This action needs your approval",
    );
    expect(await refus(bot)).toEqual([]);
    expect(sent).toBe(0);
  });
});
