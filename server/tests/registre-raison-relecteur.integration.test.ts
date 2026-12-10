// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#586) : la ligne `approval.evaluated` telle que la base la garde, pour un relais dont le
 * relecteur automatique cite la tâche.
 *
 * `registre-raison-relecteur.test.ts` tient chaque chemin du relecteur et chaque doute sur le
 * destinataire, sur un magasin en mémoire. Ici, le vrai magasin des validations écrit la ligne dans
 * `audit_events`, avec la relecture automatique activée par la personne (`setPreferences`) : vers le
 * collègue IA d'une autre personne, la charge lue en base ne garde aucun texte confié ; vers un
 * collègue IA privé de la même personne, elle garde la raison du relecteur.
 *
 * Réels : le magasin des validations, sa porte, le registre, le bureau des relais et les outils.
 * Simulés : la file, l'annuaire et le relecteur.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { and, eq } from "drizzle-orm";
import type { RunAssertion } from "../src/agents/callback-token";
import { createHandoffDesk } from "../src/agents/handoff";
import {
  createCoordinationTools,
  HANDOFF_TOOL,
} from "../src/agents/handoff-tool";
import type { AgentProfileStore } from "../src/agents/profile-store";
import type { AgentProfile } from "../src/agents/profile-types";
import {
  createApprovalService,
  RAISON_NON_GARDEE,
} from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import {
  type ApprovalContinuation,
  withApprovalContext,
} from "../src/approvals/types";
import { createAuditReader, createAuditStore } from "../src/audit";
import { createDatabase } from "../src/db/client";
import { auditEvents } from "../src/db/schema";
import { users } from "../src/db/schema/core";
import type { WorkQueue } from "../src/work/queue";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import type { Inscription } from "../src/trace-obligatoire";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `raison-relecteur-${randomUUID().slice(0, 8)}`;
const owner = `${prefix}-personne`;
const autre = `${prefix}-autre`;
const store = createApprovalStore(database);

const TACHE = `Résume la note confidentielle ${randomUUID()}`;
const LIMITES = `Seulement le dossier ${randomUUID()}`;
const ATTENDU = `Trois points sur ${randomUUID()}`;
const ARGS = {
  bot: "Research",
  task: TACHE,
  constraints: LIMITES,
  expecting: ATTENDU,
};
const CITE = `La personne a demandé : « ${TACHE} », « ${LIMITES} », « ${ATTENDU} ».`;

/** Le relecteur : il demande, et sa raison cite la tâche mot pour mot. */
const service = createApprovalService(store, undefined, undefined, {
  review: async () =>
    JSON.stringify({
      verdict: "needs_approval",
      preApproved: false,
      reason: CITE,
    }),
});

function profil(over: Partial<AgentProfile> & { id: string }): AgentProfile {
  return {
    name: over.id,
    title: "",
    roleDescription: "",
    avatarSeed: over.id,
    visibility: "private",
    endpoint: null,
    hasAuth: false,
    hasCallbackToken: false,
    hidden: false,
    pinned: false,
    systemOwned: false,
    isolated: false,
    ownerUserId: null,
    deletedAt: null,
    ...over,
  } as AgentProfile;
}

/** Les outils d'un collègue IA de la personne, avec la porte réelle, vers ce destinataire. */
function outils(destinataire: AgentProfile) {
  const audit = createAuditStore(database);
  const desk = createHandoffDesk({
    queue: {
      // Comme la vraie file : la trace d'un travail qui y entre, sur la base (#549).
      offer: async (item: { inscrire?: Inscription }) => {
        await item.inscrire?.(database as never, undefined);
        return "queued";
      },
    } as unknown as WorkQueue,
    profiles: {
      list: async () => [
        profil({ id: `${prefix}-assistant`, name: "Assistant" }),
        destinataire,
      ],
    } as unknown as AgentProfileStore,
    mayAddress: async () => true,
    actorFor: async (id) => ({ id, role: "user" }),
    auditStore: audit,
    caps: { maxDepth: 2, maxPerRun: 3 },
  });
  return createCoordinationTools({
    desk,
    caps: { maxDepth: 2, maxPerRun: 3 },
    botsReachableFrom: async () => [destinataire.id],
    route: async () => ({ reached: "nobody" }),
    auditStore: audit,
    authoriseRun: async () => true,
    approvalGate: (candidate) => service.gate(candidate),
  });
}

/** Un relais demandé à la personne : la porte inscrit sa décision, puis le run attend. */
async function relayer(bot: string, destinataire: AgentProfile) {
  const run: RunAssertion = {
    actorId: owner,
    botId: bot,
    runId: randomUUID(),
    threadId: `${prefix}-fil-${randomUUID()}`,
    depth: 0,
  };
  const toolCallId = randomUUID();
  const continuation: ApprovalContinuation = {
    runId: run.runId,
    threadId: run.threadId as string,
    toolCallId,
    toolName: HANDOFF_TOOL,
    args: ARGS,
    messages: [
      { id: "u1", role: "user", content: `Demande à Research : ${TACHE}` },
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
    initiator: { kind: "person" },
  };
  const tool = (await outils(destinataire).toolsForRun(run)).find(
    (candidate) => candidate.name === HANDOFF_TOOL,
  );
  if (!tool) throw new Error("le relais n'est pas offert à ce run");
  const dit = await withApprovalContext(continuation, () =>
    tool.execute(ARGS),
  ).catch((error: unknown) => error);
  expect(dit).toBeInstanceOf(HeadlessToolSuspension);
}

/**
 * Les lignes `approval.evaluated` de la personne pour ce collègue IA, telles que le lecteur du
 * registre les rend à l'API, à l'export et à l'écran (#587).
 */
async function lues(bot: string) {
  const page = await createAuditReader(database).list({
    limit: 100,
    eventType: "approval.evaluated",
    actorUserId: owner,
  });
  return page.events
    .map((event) => event.payload)
    .filter((payload) => payload.bot === bot);
}

/** Les lignes `approval.evaluated` de la personne pour ce collègue IA, telles que la base les garde. */
async function lignes(bot: string) {
  const rows = await database
    .select({ payload: auditEvents.payload })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.eventType, "approval.evaluated"),
        eq(auditEvents.actorUserId, owner),
      ),
    );
  return rows
    .map((row) => row.payload as Record<string, unknown>)
    .filter((payload) => payload.bot === bot);
}

beforeAll(async () => {
  await database.insert(users).values([
    { id: owner, email: `${owner}@example.test` },
    { id: autre, email: `${autre}@example.test` },
  ]);
  // La relecture automatique, activée par la personne.
  await store.policy?.setPreferences(owner, { autoReview: true });
});

afterAll(async () => {
  await database.$client.close();
});

describe("la ligne `approval.evaluated` en base (#586)", () => {
  test("vers le collègue IA d'une autre personne : aucune phrase du relecteur, aucun texte confié", async () => {
    const bot = `${prefix}-assistant`;
    await relayer(
      bot,
      profil({
        id: `${prefix}-research`,
        name: "Research",
        ownerUserId: autre,
      }),
    );

    const ecrites = await lignes(bot);
    expect(ecrites).toEqual([
      {
        decidedBy: "policy",
        bot,
        tool: `bot/${HANDOFF_TOOL}`,
        effect: "delegate",
        scope: "Research",
        outcome: {
          behaviour: "ask",
          source: "auto_review",
          reason: RAISON_NON_GARDEE,
          review: {
            verdict: "needs_approval",
            preApproved: false,
            reason: RAISON_NON_GARDEE,
            safety: "none",
          },
        },
        call: expect.any(Object),
      },
    ]);
    const ecrit = JSON.stringify(ecrites);
    for (const texte of [TACHE, LIMITES, ATTENDU])
      expect(ecrit).not.toContain(texte);
    // Escouade (#587) : déjà sans phrase, la ligne se lit telle qu'elle est écrite.
    expect(await lues(bot)).toEqual(ecrites);
  });

  test("vers un collègue IA privé de la même personne : la raison du relecteur reste", async () => {
    const bot = `${prefix}-assistant-2`;
    await relayer(
      bot,
      profil({
        id: `${prefix}-research-2`,
        name: "Research",
        ownerUserId: owner,
      }),
    );

    const ecrites = await lignes(bot);
    expect(ecrites).toHaveLength(1);
    expect(ecrites[0]?.outcome).toMatchObject({
      reason: CITE,
      review: { reason: CITE },
    });
    // Escouade (#587) : la marque de la raison gardée, et le lecteur du registre la rend.
    expect(ecrites[0]?.ownerOnly).toBe(true);
    expect(await lues(bot)).toEqual(ecrites);
  });
});
