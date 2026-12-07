// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#409) : une question `ask_person` que d'autres personnes que le propriétaire auraient
 * lue (une conversation de groupe, un canal partagé), retenue par le partage privé, est inscrite au
 * registre comme un refus, et la vue « Refusés » la montre.
 *
 * La question porte la conversation privée du propriétaire à ces personnes : il doit l'avoir permis
 * (`asking` dans `handoff-tool.ts`, `proactive/private-share.ts`). Refusée là, elle ne laissait que
 * la décision (`approval.person_decided`), hors de la vue « Refusés », ou, refusée avant la carte, la
 * décision de la porte (`approval.evaluated`) : aucune ligne de la question, quand un relais retenu
 * de même écrit `agent.handoff_refused` (#399).
 *
 * Ce que ces tests tiennent, comme pour un relais :
 * - refusée par le propriétaire à la carte du partage : une ligne `agent.escalation_refused`,
 *   `private_share_denied`, écrite avec sa décision, une seule fois ; la même demande rejouée n'en
 *   écrit pas d'autre ;
 * - refusée avant la carte, qui ne la montrerait pas en entier (#217) : une ligne,
 *   `private_share_not_shown_whole`, par refus ;
 * - en attente du propriétaire : aucune ligne ;
 * - aucune ligne ne recopie la conversation : ni la question, ni son pourquoi ;
 * - la question n'est jamais posée.
 *
 * Réels : le magasin des validations, le contrôle du partage privé, le registre et le lecteur de la
 * route du registre avec la requête de la vue « Refusés » (`REFUSED_VIEW`, importée). Les outils
 * passent par `createCoordinationTools`. Simulés : la route de la question, qui compte ce qu'on lui
 * pose, et `questionAudience`, qui dit que la question serait lue d'une autre personne.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { and, asc, eq, inArray, or } from "drizzle-orm";
import { REFUSED_VIEW } from "../../app/src/lib/audit/outcome";
import type { RunAssertion } from "../src/agents/callback-token";
import { ESCALATE_TOOL } from "../src/agents/escalation";
import { createCoordinationTools } from "../src/agents/handoff-tool";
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
import {
  createPrivateShareCheck,
  PRIVATE_SHARE_TOOL_REF,
} from "../src/proactive/private-share";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `question-partage-${randomUUID().slice(0, 8)}`;
const owner = `${prefix}-owner`;
/** Une autre personne du groupe : elle lirait la question. */
const other = `${prefix}-autre`;
const store = createApprovalStore(database);
const service = createApprovalService(store);
const reader = createAuditReader(database);

/** La route de la question : elle ne doit jamais être jointe, la question étant retenue avant. */
let posees = 0;
const coordination = createCoordinationTools({
  desk: {
    send: async () => {
      throw new Error("aucun relais ici");
    },
  },
  caps: { maxDepth: 2, maxPerRun: 3 },
  botsReachableFrom: async () => [],
  route: async () => {
    posees += 1;
    return { reached: "the group" };
  },
  auditStore: createAuditStore(database),
  authoriseRun: async () => true,
  privateShare: {
    check: createPrivateShareCheck({ approvals: service.store }),
    audienceFor: async () => null,
    questionAudience: async () => ({
      audience: {
        kind: "group",
        id: `${prefix}-groupe`,
        recipientUserIds: [owner, other],
        label: "le groupe",
      },
      origin: { kind: "private_conversation" },
    }),
  },
});

/** Ce que la conversation privée confie à la question : rien de cela ne doit entrer au registre. */
const QUESTION = `Faut-il envoyer la note confidentielle ${randomUUID()} ?`;
const WHY = `Elle cite le dossier ${randomUUID()}`;
const ARGS = { question: QUESTION, why: WHY };

/** Un appel de `ask_person` dans cette conversation, tel que le run le porte. */
function appel(
  run: RunAssertion,
  args: Record<string, unknown> = ARGS,
): ApprovalContinuation {
  const toolCallId = randomUUID();
  return {
    runId: run.runId,
    threadId: run.threadId as string,
    toolCallId,
    toolName: ESCALATE_TOOL,
    args,
    messages: [
      { id: "u1", role: "user", content: "Demande au groupe" },
      {
        id: "a1",
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: toolCallId,
            type: "function",
            function: { name: ESCALATE_TOOL, arguments: JSON.stringify(args) },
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

/** La question, telle qu'un run de ce collègue IA la pose. */
async function question(run: RunAssertion, continuation: ApprovalContinuation) {
  const tool = (await coordination.toolsForRun(run)).find(
    (candidate) => candidate.name === ESCALATE_TOOL,
  );
  if (!tool) throw new Error("la question n'est pas offerte à ce run");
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

/** Les lignes de question refusée de ce collègue IA, les plus anciennes d'abord. */
async function refus(bot: string) {
  return database
    .select({ id: auditEvents.id, payload: auditEvents.payload })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.eventType, "agent.escalation_refused"),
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

/** La ligne entière : le collègue IA, le run, le motif ; rien de la conversation. */
function ligneDeRefus(bot: string, run: RunAssertion, reason: string) {
  return { bot, run: run.runId, reason };
}

/** Les demandes de partage privé ouvertes dans cette conversation. */
async function partagesDemandes(threadId: string) {
  return (await store.list(owner)).filter(
    (row) =>
      row.action.threadId === threadId &&
      row.action.toolRef === PRIVATE_SHARE_TOOL_REF,
  );
}

/** Rien de la conversation privée au registre, ni dans la ligne gardée par la demande. */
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
  expect(texte).not.toContain(QUESTION);
  expect(texte).not.toContain(WHY);
}

beforeAll(async () => {
  await database
    .insert(users)
    .values({ id: owner, email: `${owner}@example.test` });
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

describe("#409 : une question retenue par le partage privé est un refus au registre", () => {
  test("refusée par le propriétaire à la carte du partage : une ligne `private_share_denied`, dans « Refusés », sans rien de la conversation, et une seule au rejeu", async () => {
    const bot = `${prefix}-carte`;
    posees = 0;
    // Un tour que personne ne regarde : il attend la décision.
    const run = nouveauRun(bot, { kind: "routine", id: `${prefix}-tache` });
    const continuation = appel(run);
    const asked = await question(run, continuation).catch(
      (error: unknown) => error,
    );
    expect(asked).toBeInstanceOf(HeadlessToolSuspension);
    // Demandée, et rien de refusé encore.
    expect(await refus(bot)).toEqual([]);

    const [request] = await partagesDemandes(run.threadId as string);
    if (!request) throw new Error("le partage n'a pas été demandé");
    await service.decide(owner, request.id, "deny");
    expect(await refus(bot)).toHaveLength(1);

    // La même question, rejouée telle quelle : la décision est déjà prise et déjà inscrite.
    await expect(question(run, continuation)).resolves.toBe(
      "That was not put to anybody: You declined sharing this with them. It was not sent.",
    );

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
    // Escouade (#432) : rejouée après la reprise, qui a clos la demande, la question reste refusée.
    await expect(question(run, continuation)).resolves.toBe(
      "That was not put to anybody: You declined sharing this with them. It was not sent.",
    );

    const lignes = await refus(bot);
    expect(lignes.map((ligne) => ligne.payload)).toEqual([
      ligneDeRefus(bot, run, "private_share_denied"),
    ]);
    expect(await vueRefuses(bot)).toEqual(lignes.map((ligne) => ligne.id));
    await rienDeLaConversation(bot, run.threadId);
    expect(posees).toBe(0);
  });

  test("refusée avant la carte, qui ne la montrerait pas en entier : une ligne `private_share_not_shown_whole` par refus", async () => {
    const bot = `${prefix}-pas-montree`;
    posees = 0;
    const run = nouveauRun(bot);
    // Masquée sur la carte : ce qui ressemble à un jeton. Coupée : plus longue que ce qu'elle montre.
    const masquee = { ...ARGS, why: `${WHY} Bearer abc123def` };
    const longue = { ...ARGS, question: `${QUESTION} ${"x".repeat(2100)}` };
    for (const args of [masquee, longue])
      await expect(question(run, appel(run, args))).resolves.toStartWith(
        "That was not put to anybody: Refused before asking the person: sharing private information with le groupe",
      );

    // Aucune carte : rien n'a été demandé au propriétaire.
    expect(await partagesDemandes(run.threadId as string)).toEqual([]);
    expect((await refus(bot)).map((ligne) => ligne.payload)).toEqual(
      Array(2).fill(ligneDeRefus(bot, run, "private_share_not_shown_whole")),
    );
    expect(await vueRefuses(bot)).toEqual(
      (await refus(bot)).map((ligne) => ligne.id).sort(),
    );
    await rienDeLaConversation(bot);
    expect(posees).toBe(0);
  });

  test("en attente du propriétaire : rien n'est refusé, aucune ligne", async () => {
    const bot = `${prefix}-attente`;
    posees = 0;
    const run = nouveauRun(bot);
    await expect(question(run, appel(run))).resolves.toStartWith(
      "That was not put to anybody yet:",
    );
    expect(await refus(bot)).toEqual([]);
    expect(posees).toBe(0);
  });
});
