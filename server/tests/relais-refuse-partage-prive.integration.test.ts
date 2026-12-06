// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#399) : un passage de relais au collègue IA d'une autre personne, que le contrôle du
 * partage privé arrête, est inscrit au registre comme les autres refus de relais, et la vue
 * « Refusés » le montre.
 *
 * Passer la main au collègue IA d'une autre personne lui fait lire la conversation privée du
 * propriétaire : le propriétaire doit l'avoir permis (`sharePermission` dans `handoff-tool.ts`,
 * `proactive/private-share.ts`). Refusé là, le relais ne laissait que la décision
 * (`approval.person_decided`), hors de la vue « Refusés », ou, refusé avant la carte, la décision de
 * la porte (`approval.evaluated`) : aucune ligne `agent.handoff_refused`, alors que la PR 396 (#394)
 * l'écrit pour un relais refusé à la carte de validation et à la porte.
 *
 * Ce que ces tests tiennent :
 * - refusé par le propriétaire à la carte du partage : une ligne, `private_share_denied`, écrite avec
 *   sa décision, une seule fois ; la même demande rejouée n'en écrit pas d'autre ;
 * - refusé avant la carte, qui ne montrerait pas le texte en entier (#217) : une ligne,
 *   `private_share_not_shown_whole`, par refus ;
 * - en attente du propriétaire, ou sans conversation où le lui demander : aucune ligne ;
 * - aucune ligne ne recopie la conversation : ni la tâche, ni ses contraintes ;
 * - rien n'est jamais envoyé au bureau des relais.
 *
 * Réels : le magasin des validations, sa porte et le contrôle du partage privé, branchés comme dans
 * `coordination-wiring.ts` (`approvals: approvalService.store`), le registre, et le lecteur de la
 * route du registre avec la requête de la vue « Refusés » telle que la page l'envoie (`REFUSED_VIEW`,
 * importée). Les outils passent par `createCoordinationTools`, comme dans un run (`toolsForRun`) et
 * comme depuis un collègue distant ou une reprise (`call`). Simulés : le bureau, qui compte ce qu'on
 * lui envoie, et `audienceFor`, qui dit que « Research » est le collègue IA d'une autre personne.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { and, asc, eq, inArray, or, sql } from "drizzle-orm";
import { REFUSED_VIEW } from "../../app/src/lib/audit/outcome";
import type { RunAssertion } from "../src/agents/callback-token";
import type { HandoffDesk } from "../src/agents/handoff";
import {
  createCoordinationTools,
  HANDOFF_TOOL,
} from "../src/agents/handoff-tool";
import {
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
import {
  createPrivateShareCheck,
  PRIVATE_SHARE_TOOL_REF,
} from "../src/proactive/private-share";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `relais-partage-${randomUUID().slice(0, 8)}`;
const owner = `${prefix}-owner`;
/** La personne à qui appartient « Research » : elle lirait la conversation du propriétaire. */
const other = `${prefix}-autre`;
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

/** Ce que la conversation privée confie au relais : rien de cela ne doit entrer au registre. */
const TASK = `Résume la note confidentielle ${randomUUID()}`;
const CONSTRAINTS = `Seulement le dossier ${randomUUID()}`;
const EXPECTING = `Une liste de trois points ${randomUUID()}`;
const ARGS = {
  bot: "Research",
  task: TASK,
  constraints: CONSTRAINTS,
  expecting: EXPECTING,
};

/** Un appel de `message_bot` dans cette conversation, tel que le run le porte. */
function appel(
  run: RunAssertion,
  args: Record<string, unknown> = ARGS,
  toolCallId = randomUUID(),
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

const motifs = async (bot: string) =>
  (await refus(bot)).map(
    (ligne) => (ligne.payload as { reason?: string }).reason,
  );

/** Ce que rend la vue « Refusés » pour ce collègue IA, par identifiant. */
async function vueRefuses(bot: string): Promise<string[]> {
  const url = new URL(`http://localhost/api/admin/audit-events${REFUSED_VIEW}`);
  url.searchParams.set("targetId", bot);
  url.searchParams.set("limit", "100");
  const page = await reader.list(auditQueryFromUrl(url));
  return page.events.map((event) => event.id).sort();
}

/** Les demandes de partage privé ouvertes dans cette conversation. */
async function partagesDemandes(threadId: string) {
  return (await store.list(owner)).filter(
    (row) =>
      row.action.threadId === threadId &&
      row.action.toolRef === PRIVATE_SHARE_TOOL_REF,
  );
}

/**
 * La ligne entière d'un refus de relais : celle du bureau des relais (`handoffRefusedRow`), le
 * motif en plus. Rien d'autre, ni le public du partage, ni rien de la conversation (revue de la
 * PR 407).
 */
function ligneDeRefus(bot: string, run: RunAssertion, reason: string) {
  return {
    bot,
    from: bot,
    target: "Research",
    run: run.runId,
    depth: 0,
    reason,
  };
}

/**
 * Rien de la conversation privée au registre : ni la tâche, ni ses contraintes, ni ce qu'on attend
 * en retour, dans aucune ligne de ce propriétaire ou de ce collègue IA, ni dans la ligne de refus
 * gardée par la demande.
 */
async function rienDeLaConversation(bot: string, threadId?: string) {
  const lignes = await database
    .select()
    .from(auditEvents)
    .where(
      or(eq(auditEvents.actorUserId, owner), eq(auditEvents.targetId, bot)),
    );
  expect(lignes.length).toBeGreaterThan(0);
  const declined = threadId
    ? (await partagesDemandes(threadId)).map((row) => row.action.declined)
    : [];
  const texte = JSON.stringify([lignes, declined]);
  expect(texte).not.toContain(TASK);
  expect(texte).not.toContain(CONSTRAINTS);
  expect(texte).not.toContain(EXPECTING);
}

beforeAll(async () => {
  await database
    .insert(users)
    .values({ id: owner, email: `${owner}@example.test` });
  // Le relais lui-même n'est pas demandé : seul le partage privé l'est, toujours.
  await store.setEnabled(owner, false);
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

describe("#399 : un relais refusé au partage privé est un refus de relais au registre", () => {
  test("refusé par le propriétaire à la carte du partage : une ligne `private_share_denied`, dans « Refusés », sans rien de la conversation", async () => {
    const bot = `${prefix}-carte`;
    sent = 0;
    // Un tour que personne ne regarde : il attend la décision, puis reprend.
    const run = nouveauRun(bot, { kind: "routine", id: `${prefix}-tache` });
    const continuation = appel(run);
    const asked = await relais(run, continuation).catch(
      (error: unknown) => error,
    );
    expect(asked).toBeInstanceOf(HeadlessToolSuspension);
    // Demandé, et rien de refusé encore.
    expect(await refus(bot)).toEqual([]);

    const [request] = await partagesDemandes(run.threadId as string);
    if (!request) throw new Error("le partage n'a pas été demandé");
    await service.decide(owner, request.id, "deny");
    // La reprise ne relance pas l'outil : elle rend le refus à la conversation.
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

    const lignes = await refus(bot);
    // La forme de la ligne du bureau des relais (`handoffRefusedRow`), le motif en plus.
    expect(lignes.map((ligne) => ligne.payload)).toEqual([
      ligneDeRefus(bot, run, "private_share_denied"),
    ]);
    expect(await vueRefuses(bot)).toEqual(lignes.map((ligne) => ligne.id));
    await rienDeLaConversation(bot, run.threadId);
    expect(sent).toBe(0);
  });

  test("la même demande rejouée après le refus, par le run puis par `call` : aucune ligne de plus", async () => {
    const bot = `${prefix}-rejeu`;
    sent = 0;
    // Le tour de la personne elle-même : on lui répond qu'on attend sa permission.
    const run = nouveauRun(bot);
    const continuation = appel(run);
    await expect(relais(run, continuation)).resolves.toStartWith(
      "That handoff was not sent yet: Waiting for permission to share private information with Research.",
    );
    const [request] = await partagesDemandes(run.threadId as string);
    if (!request) throw new Error("le partage n'a pas été demandé");
    await service.decide(owner, request.id, "deny");
    expect(await motifs(bot)).toEqual(["private_share_denied"]);

    // Le même appel, rejoué tel quel : la décision est déjà prise et déjà inscrite.
    const declined =
      "That handoff was not sent: You declined sharing this with them. It was not sent.";
    await expect(relais(run, continuation)).resolves.toBe(declined);
    await expect(
      withApprovalContext(continuation, () =>
        coordination.call({ name: HANDOFF_TOOL, args: ARGS, run }),
      ),
    ).resolves.toEqual({
      text: `${REFUSAL_MARKER} ${declined}`,
      isError: true,
    });

    expect((await refus(bot)).map((ligne) => ligne.payload)).toEqual([
      ligneDeRefus(bot, run, "private_share_denied"),
    ]);
    expect(await vueRefuses(bot)).toEqual(
      (await refus(bot)).map((ligne) => ligne.id),
    );
    await rienDeLaConversation(bot, run.threadId);
    expect(sent).toBe(0);
  });

  test("refusé avant la carte, qui ne montrerait pas le texte en entier : une ligne `private_share_not_shown_whole` par refus", async () => {
    const bot = `${prefix}-pas-montre`;
    sent = 0;
    const run = nouveauRun(bot);
    // Masqué sur la carte : ce qui ressemble à un jeton.
    const masque = { ...ARGS, constraints: `${CONSTRAINTS} Bearer abc123def` };
    // Coupé sur la carte : plus long que ce qu'elle montre.
    const long = { ...ARGS, task: `${TASK} ${"x".repeat(2100)}` };

    for (const args of [masque, long]) {
      const continuation = appel(run, args);
      await expect(relais(run, continuation)).resolves.toStartWith(
        "That handoff was not sent: Refused before asking the person: sharing private information with Research",
      );
    }
    // Et par le chemin d'un collègue distant ou d'une reprise.
    await expect(
      withApprovalContext(appel(run, masque), () =>
        coordination.call({ name: HANDOFF_TOOL, args: masque, run }),
      ),
    ).resolves.toMatchObject({ isError: true });

    // Aucune carte : rien n'a été demandé au propriétaire.
    expect(await partagesDemandes(run.threadId as string)).toEqual([]);
    // Revue de la PR 407 : la ligne entière, pas seulement son motif. L'outil l'écrit lui-même, à
    // part de la décision : rien de plus que la ligne des autres refus de relais.
    expect((await refus(bot)).map((ligne) => ligne.payload)).toEqual(
      Array(3).fill(ligneDeRefus(bot, run, "private_share_not_shown_whole")),
    );
    // Chaque refus a aussi sa décision de la porte, sans le texte (#217).
    const decisions = await database
      .select({ id: auditEvents.id })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.eventType, "approval.evaluated"),
          eq(auditEvents.actorUserId, owner),
          sql`${auditEvents.payload} ->> 'bot' = ${bot}`,
          sql`${auditEvents.payload} -> 'outcome' ->> 'behaviour' = 'deny'`,
        ),
      );
    expect(decisions).toHaveLength(3);
    expect(await vueRefuses(bot)).toEqual(
      (await refus(bot)).map((ligne) => ligne.id).sort(),
    );
    await rienDeLaConversation(bot);
    expect(sent).toBe(0);
  });

  test("en attente du propriétaire : rien n'est refusé, aucune ligne", async () => {
    const bot = `${prefix}-attente`;
    sent = 0;
    const run = nouveauRun(bot);
    await expect(relais(run, appel(run))).resolves.toStartWith(
      "That handoff was not sent yet:",
    );
    const headless = nouveauRun(bot, { kind: "routine", id: `${prefix}-t2` });
    await expect(
      relais(headless, appel(headless)).catch((error: unknown) => error),
    ).resolves.toBeInstanceOf(HeadlessToolSuspension);

    expect(await refus(bot)).toEqual([]);
    expect(sent).toBe(0);
  });

  test("sans conversation où demander au propriétaire : non envoyé, et rien d'inscrit, comme à la porte des validations (#394)", async () => {
    const bot = `${prefix}-sans-conversation`;
    sent = 0;
    const run = nouveauRun(bot);
    const tool = (await coordination.toolsForRun(run)).find(
      (candidate) => candidate.name === HANDOFF_TOOL,
    );
    // Hors de tout appel d'une conversation : personne à qui demander, rien n'a été refusé.
    await expect(tool?.execute(ARGS)).resolves.toStartWith(
      "That handoff was not sent: Sharing private information with other people needs your permission",
    );
    expect(await refus(bot)).toEqual([]);
    expect(sent).toBe(0);
  });
});
