// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#409) : validations activées, un passage de relais au collègue IA d'une autre personne
 * part une fois que les deux accords qu'il demande sont donnés, et pas avant.
 *
 * Deux accords distincts, chacun sur sa carte :
 * - celui de la personne qui envoie le relais, à la carte de validation du relais (la porte des
 *   validations, `effect: delegate`) ;
 * - puis celui du propriétaire de la conversation privée, à la carte du partage privé
 *   (`proactive/private-share.ts`) : le collègue IA d'une autre personne lirait sa conversation.
 *
 * Le défaut : après « Autoriser une fois » sur la carte du relais, la reprise refaisait le contrôle
 * du partage avec l'identifiant d'appel de la demande du relais. `store.open` retrouvait cette
 * demande, d'une autre empreinte, et levait « The approved action has changed. » : le relais ne
 * partait jamais, et la carte du partage n'était jamais ouverte.
 *
 * Ce que ces tests tiennent :
 * - après l'accord du relais, le partage est demandé au propriétaire par sa propre demande, d'une
 *   autre empreinte que celle du relais, et rien n'est envoyé ;
 * - après l'accord du partage, le relais part, une fois, avec ce que la carte du relais a montré ;
 * - le partage refusé, rien ne part, et le refus de relais est inscrit une fois ;
 * - aucun accord ne sert à une autre action que celle qu'il a vue : un accord du relais ne vaut pas
 *   accord du partage, l'accord du partage ne fait pas partir un autre relais, et la reprise du
 *   partage ne fait partir le relais qu'avec l'accord de ce même appel, à son empreinte.
 *
 * Réels : le magasin des validations, sa porte et sa reprise (`service.resume`, avec le re-contrôle
 * `validateReentry`), l'exécuteur des actions validées (`approvals/execute.ts`), le contrôle du
 * partage privé branché comme dans `coordination-wiring.ts`, le registre. Les outils passent par
 * `createCoordinationTools`. Simulés : le bureau, qui garde ce qu'on lui envoie, et `audienceFor`,
 * qui dit que « Research » est le collègue IA d'une autre personne.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { RunAssertion } from "../src/agents/callback-token";
import type { HandoffDesk } from "../src/agents/handoff";
import {
  createCoordinationTools,
  HANDED_OVER,
  HANDOFF_TOOL,
} from "../src/agents/handoff-tool";
import { createApprovedActionExecutor } from "../src/approvals/execute";
import {
  createApprovalService,
  DECLINED_BY_PERSON,
} from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import {
  type ApprovalAction,
  type ApprovalContinuation,
  type ApprovalRecord,
  withApprovalContext,
} from "../src/approvals/types";
import { createAuditStore, PERSON_INITIATOR } from "../src/audit";
import { createDatabase } from "../src/db/client";
import { approvalRequests, auditEvents } from "../src/db/schema";
import { users } from "../src/db/schema/core";
import { workItems } from "../src/db/schema/work";
import { REFUSAL_MARKER } from "../src/plugins/tools";
import {
  createPrivateShareCheck,
  PRIVATE_SHARE_TOOL_REF,
} from "../src/proactive/private-share";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `relais-valide-${randomUUID().slice(0, 8)}`;
const owner = `${prefix}-owner`;
/** La personne à qui appartient « Research » : elle lirait la conversation du propriétaire. */
const other = `${prefix}-autre`;
const store = createApprovalStore(database);
const service = createApprovalService(store);

/** Ce que le bureau a reçu, dans l'ordre. */
const envoyes: { from: string; target: string; task: string }[] = [];
const desk: HandoffDesk = {
  send: async (input) => {
    envoyes.push({
      from: input.from.botId,
      target: input.target,
      task: input.envelope.task,
    });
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
  privateShare: {
    check: createPrivateShareCheck({ approvals: service.store }),
    audienceFor: async (_from, target) =>
      target === "Research"
        ? {
            kind: "handoff",
            id: other,
            recipientUserIds: [other],
            label: "Research",
          }
        : null,
  },
});

/** L'exécuteur des actions validées, branché comme dans `index.ts` pour un relais. */
const execute = createApprovedActionExecutor({
  sourceFor: async () => ({ channelId: "conversation" }),
  gate: service.gate,
  computerTools: async () => [],
  hostTools: () => [],
  callTool: async () => {
    throw new Error("un relais n'est pas un appel d'application");
  },
  credentialActorFor: async (actorId) => actorId,
  spendOneTimeConsent: async () => {},
  coordinationCall: (input) => coordination.call(input),
  answer: (result) => result.text,
  privateShareToolRef: PRIVATE_SHARE_TOOL_REF,
  refusalMarker: REFUSAL_MARKER,
  personInitiator: PERSON_INITIATOR,
});

/** Ce que la conversation privée confie au relais. */
const TASK = `Résume la note confidentielle ${randomUUID()}`;
const ARGS = { bot: "Research", task: TASK };

/** Un appel de `message_bot` dans cette conversation, tel que le run le porte. */
function appel(
  run: RunAssertion,
  args: Record<string, unknown> = ARGS,
  toolCallId: string = randomUUID(),
): ApprovalContinuation {
  return {
    runId: run.runId,
    threadId: run.threadId as string,
    toolCallId,
    toolName: HANDOFF_TOOL,
    args,
    messages: [
      { id: "u1", role: "user", content: "Demande à Research la note" },
      {
        id: "a1",
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: toolCallId,
            type: "function",
            function: { name: HANDOFF_TOOL, arguments: JSON.stringify(args) },
          },
        ],
      },
    ],
    state: {},
    context: [],
    forwardedProps: {},
    ...(run.initiator ? { initiator: run.initiator } : {}),
  };
}

/** Le relais, tel qu'un run de ce collègue IA l'appelle. */
async function relais(run: RunAssertion, continuation: ApprovalContinuation) {
  const tool = (await coordination.toolsForRun(run)).find(
    (candidate) => candidate.name === HANDOFF_TOOL,
  );
  if (!tool) throw new Error("le relais n'est pas offert à ce run");
  return withApprovalContext(continuation, () =>
    tool.execute(continuation.args),
  );
}

function nouveauRun(
  bot: string,
  initiator?: RunAssertion["initiator"],
): RunAssertion {
  return {
    actorId: owner,
    botId: bot,
    runId: randomUUID(),
    threadId: `${prefix}-thread-${randomUUID()}`,
    depth: 0,
    ...(initiator ? { initiator } : {}),
  };
}

/** Les demandes de cette conversation, les plus anciennes d'abord, par ce qu'elles demandent. */
async function demandes(threadId: string) {
  const rows = (await store.list(owner)).filter(
    (row) => row.action.threadId === threadId,
  );
  return rows.reverse();
}
async function demandesDe(threadId: string, toolRef: string) {
  return (await demandes(threadId)).filter(
    (row) => row.action.toolRef === toolRef,
  );
}

/** La reprise d'une demande décidée, comme le balayage des reprises la fait. */
async function reprendre(id: string) {
  const continued: { content: string; error?: string }[] = [];
  await service.resume(owner, id, {
    validate: (action) =>
      service.validateReentry(action, () => execute(action)),
    execute,
    continue: async ({ result }) => {
      continued.push(result);
    },
  });
  return continued;
}

async function refusDeRelais(bot: string) {
  return database
    .select({ payload: auditEvents.payload })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.eventType, "agent.handoff_refused"),
        eq(auditEvents.targetId, bot),
      ),
    )
    .orderBy(asc(auditEvents.createdAt));
}

/**
 * Jusqu'à la carte du partage : le relais demandé, autorisé une fois, repris. Rend la demande du
 * relais, celle du partage, et ce que la reprise du relais a rendu à la conversation.
 */
async function jusquAuPartage(run: RunAssertion, toolCallId?: string) {
  const continuation = appel(run, ARGS, toolCallId);
  const asked = await relais(run, continuation).catch(
    (error: unknown) => error,
  );
  // La carte du relais : la porte des validations attend la personne, rien n'est parti.
  expect(asked).toBeInstanceOf(HeadlessToolSuspension);
  // Les demandes de cet appel-ci : un même run peut en faire plusieurs.
  const deCetAppel = async (toolRef: string) =>
    (await demandesDe(run.threadId as string, toolRef)).filter(
      (row) => row.action.continuation?.toolCallId === continuation.toolCallId,
    );
  const [demandeDuRelais] = await deCetAppel(`bot/${HANDOFF_TOOL}`);
  if (!demandeDuRelais) throw new Error("le relais n'a pas été demandé");
  expect(demandeDuRelais.action.toolCallId).toBe(continuation.toolCallId);

  await service.decide(owner, demandeDuRelais.id, "allow_once");
  const repriseDuRelais = await reprendre(demandeDuRelais.id);
  const [demandeDuPartage, ...deTrop] = await deCetAppel(
    PRIVATE_SHARE_TOOL_REF,
  );
  // Une seule demande de partage pour cet appel.
  expect(deTrop).toEqual([]);
  return { continuation, demandeDuRelais, demandeDuPartage, repriseDuRelais };
}

beforeAll(async () => {
  await database
    .insert(users)
    .values({ id: owner, email: `${owner}@example.test` });
  // Les validations activées : le relais lui-même est demandé à la personne.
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

describe("#409 : validations activées, le relais au collègue IA d'une autre personne demande ses deux accords, puis part", () => {
  test("le relais autorisé une fois : le partage est demandé au propriétaire par sa propre demande, et rien ne part avant son accord", async () => {
    const bot = `${prefix}-attente`;
    envoyes.length = 0;
    const run = nouveauRun(bot);
    const { continuation, demandeDuRelais, demandeDuPartage, repriseDuRelais } =
      await jusquAuPartage(run);

    // La reprise du relais ne bute plus sur la demande du relais : elle dit qu'elle attend le partage.
    expect(repriseDuRelais).toHaveLength(1);
    expect(repriseDuRelais[0]?.content).not.toContain(
      "The approved action has changed.",
    );
    expect(repriseDuRelais[0]?.content).toContain(
      "Waiting for permission to share private information with Research.",
    );
    // Le partage est demandé au propriétaire, par sa propre demande, d'une autre empreinte.
    if (!demandeDuPartage) throw new Error("le partage n'a pas été demandé");
    expect(demandeDuPartage.status).toBe("pending");
    expect(demandeDuPartage.id).not.toBe(demandeDuRelais.id);
    expect(demandeDuPartage.action.actionDigest).not.toBe(
      demandeDuRelais.action.actionDigest,
    );
    expect(demandeDuPartage.action.actorId).toBe(owner);
    // Rattachée au même appel de la conversation : sa reprise y répond.
    const suite = demandeDuPartage.action.continuation;
    if (!suite) throw new Error("le partage n'est rattaché à aucun appel");
    expect(suite.toolCallId).toBe(continuation.toolCallId);
    expect(demandeDuPartage.action.runId).toBe(run.runId);
    // L'accord du relais ne vaut pas accord du partage : rien n'est parti.
    expect(envoyes).toEqual([]);
    expect(await refusDeRelais(bot)).toEqual([]);
  });

  test("le partage autorisé à son tour : le relais part, une fois, avec ce que la carte du relais a montré", async () => {
    const bot = `${prefix}-part`;
    envoyes.length = 0;
    const run = nouveauRun(bot);
    const { demandeDuRelais, demandeDuPartage } = await jusquAuPartage(run);
    if (!demandeDuPartage) throw new Error("le partage n'a pas été demandé");

    await service.decide(owner, demandeDuPartage.id, "allow_once");
    const repriseDuPartage = await reprendre(demandeDuPartage.id);

    // Le relais est parti, une fois, tel que la personne l'a autorisé.
    expect(envoyes).toEqual([{ from: bot, target: "Research", task: TASK }]);
    // Une réponse, sans erreur : celle d'un relais passé.
    expect(repriseDuPartage).toEqual([
      { content: expect.stringMatching(new RegExp(`^${HANDED_OVER}`)) },
    ]);
    expect(Object.keys(repriseDuPartage[0] ?? { absente: true })).toEqual([
      "content",
    ]);
    // Chaque demande est allée au bout, une fois : rejouées, aucune ne renvoie le relais.
    expect((await store.get(owner, demandeDuRelais.id)).status).toBe(
      "completed",
    );
    expect((await store.get(owner, demandeDuPartage.id)).status).toBe(
      "completed",
    );
    expect(await reprendre(demandeDuPartage.id)).toEqual([]);
    expect(await reprendre(demandeDuRelais.id)).toEqual([]);
    expect(envoyes).toHaveLength(1);
    expect(await refusDeRelais(bot)).toEqual([]);
  });

  test("un tour que personne ne regarde : il attend de même le partage, puis le relais part", async () => {
    const bot = `${prefix}-tache`;
    envoyes.length = 0;
    const run = nouveauRun(bot, { kind: "routine", id: `${prefix}-routine` });
    const { demandeDuPartage, repriseDuRelais } = await jusquAuPartage(run);
    expect(repriseDuRelais[0]?.content).toContain(
      "Waiting for permission to share private information with Research.",
    );
    if (!demandeDuPartage) throw new Error("le partage n'a pas été demandé");
    expect(envoyes).toEqual([]);

    await service.decide(owner, demandeDuPartage.id, "allow_once");
    const repriseDuPartage = await reprendre(demandeDuPartage.id);
    expect(repriseDuPartage[0]?.content).toStartWith(HANDED_OVER);
    expect(envoyes).toEqual([{ from: bot, target: "Research", task: TASK }]);
  });

  test("le partage refusé par le propriétaire : rien ne part, et le refus de relais est inscrit une fois", async () => {
    const bot = `${prefix}-refus`;
    envoyes.length = 0;
    const run = nouveauRun(bot);
    const { demandeDuPartage } = await jusquAuPartage(run);
    if (!demandeDuPartage) throw new Error("le partage n'a pas été demandé");

    await service.decide(owner, demandeDuPartage.id, "deny");
    expect(await reprendre(demandeDuPartage.id)).toEqual([
      { content: DECLINED_BY_PERSON, error: DECLINED_BY_PERSON },
    ]);
    expect(envoyes).toEqual([]);
    expect(
      (await refusDeRelais(bot)).map(
        (ligne) => (ligne.payload as { reason?: string }).reason,
      ),
    ).toEqual(["private_share_denied"]);
  });

  test("l'accord du partage ne fait pas partir un autre relais : le même relais refait est redemandé à la personne", async () => {
    const bot = `${prefix}-autre-appel`;
    envoyes.length = 0;
    const run = nouveauRun(bot);
    const { demandeDuPartage } = await jusquAuPartage(run);
    if (!demandeDuPartage) throw new Error("le partage n'a pas été demandé");
    await service.decide(owner, demandeDuPartage.id, "allow_once");
    await reprendre(demandeDuPartage.id);
    expect(envoyes).toHaveLength(1);

    // Un nouvel appel, mêmes arguments : la carte du relais revient, rien ne part.
    const encore = await relais(run, appel(run)).catch(
      (error: unknown) => error,
    );
    expect(encore).toBeInstanceOf(HeadlessToolSuspension);
    expect(envoyes).toHaveLength(1);
  });

  test("la reprise du partage ne fait partir le relais qu'avec l'accord de ce même appel, exécuté sans aboutir, à son empreinte", async () => {
    const bot = `${prefix}-empreinte`;
    envoyes.length = 0;

    // Un premier relais, autorisé, puis parti à l'accord de son partage : son accord est dépensé.
    const premier = await jusquAuPartage(nouveauRun(bot));
    if (!premier.demandeDuPartage)
      throw new Error("le partage n'a pas été demandé");
    await service.decide(owner, premier.demandeDuPartage.id, "allow_once");
    await reprendre(premier.demandeDuPartage.id);
    expect(envoyes).toHaveLength(1);

    // Le relais à l'épreuve, jusqu'à sa carte du partage, qui nomme l'accord du relais.
    const run = nouveauRun(bot);
    const second = await jusquAuPartage(run);
    const accord = second.demandeDuRelais;
    const partage = second.demandeDuPartage;
    if (!partage) throw new Error("le partage n'a pas été demandé");
    const vraieRetenue = {
      approvalId: accord.id,
      actionDigest: accord.action.actionDigest,
    };
    expect(partage.action.actionRetenue).toEqual(vraieRetenue);
    // Des accords de la même empreinte, que la demande du partage ne nomme pas : le même run, un
    // autre appel ; un autre run, le même identifiant d'appel.
    const memeRun = (await jusquAuPartage(run)).demandeDuRelais;
    const memeAppel = (
      await jusquAuPartage(nouveauRun(bot), second.continuation.toolCallId)
    ).demandeDuRelais;
    for (const autre of [premier.demandeDuRelais, memeRun, memeAppel])
      expect(autre.action.actionDigest).toBe(accord.action.actionDigest);
    expect(envoyes).toHaveLength(1);

    const original = {
      partage: (await store.get(owner, partage.id)).action,
      accord: await store.get(owner, accord.id),
    };
    /** La demande du partage, falsifiée en base, rouverte, autorisée, reprise, puis remise. */
    const rejouer = async (
      falsifier: () => Promise<unknown>,
      remettre: () => Promise<unknown> = async () => undefined,
    ) => {
      await falsifier();
      await database
        .update(approvalRequests)
        .set({
          status: "pending",
          decision: null,
          decidedAt: null,
          consumedAt: null,
          completedAt: null,
          result: null,
        })
        .where(eq(approvalRequests.id, partage.id));
      await service.decide(owner, partage.id, "allow_once");
      const reprise = await reprendre(partage.id);
      await remettre();
      // Remises telles qu'elles étaient, pour le cas suivant.
      expect((await store.get(owner, partage.id)).action).toEqual(
        original.partage,
      );
      const accordRemis = await store.get(owner, accord.id);
      expect([accordRemis.consumedAt, accordRemis.result]).toEqual([
        original.accord.consumedAt,
        original.accord.result,
      ]);
      return reprise;
    };
    /** L'action de la demande du partage, changée en base. */
    const lePartage = async (
      changer: (action: ApprovalAction) => ApprovalAction,
    ) => {
      const action = changer((await store.get(owner, partage.id)).action);
      await database
        .update(approvalRequests)
        .set({ action })
        .where(eq(approvalRequests.id, partage.id));
    };
    const retenir =
      (actionRetenue: { approvalId: string; actionDigest: string }) => () =>
        lePartage((action) => ({ ...action, actionRetenue }));
    const remettreLaRetenue = retenir(vraieRetenue);
    const lAccord = (set: Partial<typeof approvalRequests.$inferInsert>) =>
      database
        .update(approvalRequests)
        .set(set)
        .where(eq(approvalRequests.id, accord.id));
    const telQuel = original.accord;
    const autreAccord = (autre: ApprovalRecord) =>
      retenir({
        approvalId: autre.id,
        actionDigest: autre.action.actionDigest,
      });

    /*
     * Un autre accord que celui de cet appel, ou celui-ci sans ce qui le rend valable : la reprise
     * ne le porte pas. Le collègue IA est invité à renvoyer, ce qui redemanderait le relais ; rien
     * ne part.
     */
    const nonPortes: [
      string,
      () => Promise<unknown>,
      () => Promise<unknown>,
    ][] = [
      [
        "l'accord d'un autre relais, déjà parti",
        autreAccord(premier.demandeDuRelais),
        remettreLaRetenue,
      ],
      [
        "l'accord d'un autre appel du même run",
        autreAccord(memeRun),
        remettreLaRetenue,
      ],
      [
        "l'accord d'un autre run, au même identifiant d'appel",
        autreAccord(memeAppel),
        remettreLaRetenue,
      ],
      [
        "cet accord, sous une autre empreinte",
        retenir({ approvalId: accord.id, actionDigest: "0".repeat(64) }),
        remettreLaRetenue,
      ],
      [
        "cet accord, jamais exécuté",
        () => lAccord({ consumedAt: null }),
        () => lAccord({ consumedAt: telQuel.consumedAt }),
      ],
      [
        "cet accord, exécuté jusqu'au bout",
        () => lAccord({ result: { content: `${HANDED_OVER}Research.` } }),
        () => lAccord({ result: telQuel.result }),
      ],
    ];
    for (const [cas, falsifier, remettre] of nonPortes) {
      const reprise = await rejouer(falsifier, remettre);
      expect({ cas, reprise }).toEqual({
        cas,
        reprise: [
          {
            content:
              "The person allowed this share. Send it again now, unchanged.",
          },
        ],
      });
      expect({ cas, envoyes: envoyes.length }).toEqual({ cas, envoyes: 1 });
    }

    /*
     * L'accord porté, mais l'appel repris n'est plus celui qu'il a vu (un autre collègue IA, que le
     * partage privé ne retiendrait pas) : la porte le compare à l'empreinte de l'accord, et refuse.
     */
    const collegue = (bot: string) => () =>
      lePartage((action) => {
        const continuation = action.continuation as ApprovalContinuation;
        return {
          ...action,
          continuation: {
            ...continuation,
            args: { ...(continuation.args as object), bot },
          },
        };
      });
    const ailleurs = await rejouer(collegue("Ailleurs"), collegue("Research"));
    expect(ailleurs).toHaveLength(1);
    expect(ailleurs[0]?.error).toContain("That handoff was not sent");
    expect(envoyes).toHaveLength(1);

    // Témoin : la même demande, remise telle qu'elle était, fait partir ce relais, et lui seul.
    const temoin = await rejouer(async () => undefined);
    expect(temoin[0]?.content).toStartWith(HANDED_OVER);
    expect(envoyes).toEqual([
      { from: bot, target: "Research", task: TASK },
      { from: bot, target: "Research", task: TASK },
    ]);
  });

  test("la carte du partage reste sous l'appel du relais, dans la liste des demandes du propriétaire", async () => {
    const bot = `${prefix}-carte`;
    envoyes.length = 0;
    const run = nouveauRun(bot);
    const { continuation, demandeDuRelais, demandeDuPartage } =
      await jusquAuPartage(run);
    if (!demandeDuPartage) throw new Error("le partage n'a pas été demandé");
    // Sa clé est à part : celle de l'appel est prise par l'accord du relais.
    expect(demandeDuPartage.action.toolCallId).not.toBe(
      continuation.toolCallId,
    );
    // Ce que la page reçoit : les deux demandes sous le même appel, la plus récente d'abord, et elle
    // en attente du propriétaire. C'est elle que la carte sous l'appel montre.
    const { requests } = await service.inbox(owner);
    const sousLAppel = requests.filter(
      (request) => request.action.toolCallId === continuation.toolCallId,
    );
    expect(sousLAppel.map((request) => [request.id, request.status])).toEqual([
      [demandeDuPartage.id, "pending"],
      [demandeDuRelais.id, "completed"],
    ]);
    expect(sousLAppel[0]?.action.toolRef).toBe(PRIVATE_SHARE_TOOL_REF);
    expect(envoyes).toEqual([]);
  });
});
